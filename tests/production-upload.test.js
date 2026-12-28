'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const production = require('../config/env/production/plugins');

test('production uploads use S3 independently of email settings', () => {
  const vars = {
    AWS_ACCESS_KEY_ID: 'dummy-id',
    AWS_ACCESS_SECRET: 'dummy-secret',
    AWS_BUCKET: 'example-media',
    AWS_ROOT_PATH: 'strapi-cloud',
    AWS_REGION: 'ap-south-1',
    SES_ENABLED: 'false',
  };
  const env = (key, fallback) => vars[key] ?? fallback;
  const { upload, email } = production({ env });
  assert.ok(email.config.settings.defaultReplyTo);
  assert.equal(upload.config.provider, 'aws-s3');
  assert.equal(upload.config.providerOptions.rootPath, 'strapi-cloud');
  assert.deepEqual(upload.config.providerOptions.s3Options, {
    credentials: { accessKeyId: 'dummy-id', secretAccessKey: 'dummy-secret' },
    region: 'ap-south-1',
    params: { ACL: 'public-read', Bucket: 'example-media' },
  });
  assert.deepEqual(upload.config.actionOptions, {
    upload: {}, uploadStream: {}, replace: {}, replaceStream: {}, delete: {},
  });
  const root = require('../config/plugins');
  assert.notEqual(root({ env }).upload.config.provider, 'aws-s3');
  vars.NODE_ENV = 'production';
  assert.deepEqual(root({ env }).upload, upload);
  assert.deepEqual(upload.config.breakpoints, {});

});

test('a configured production bucket requires a distinct folder setting per deployment', () => {
  function options(prefix) {
    const vars = { AWS_BUCKET: 'example-media', AWS_ROOT_PATH: prefix };
    const env = (key, fallback) => vars[key] ?? fallback;
    return production({ env }).upload.config.providerOptions;
  }
  for (const prefix of ['strapi-cloud', 'railway']) {
    assert.equal(options(prefix).rootPath, prefix);
  }
  for (const prefix of [undefined, '', '   ', '/', '../railway', 'strapi-cloud/railway', 'railway/']) {
    assert.throws(() => options(prefix), /AWS_ROOT_PATH/);
  }
});


test('production replaces inherited Cloud storage options before upload registration', (t) => {
  const extend = require('../src/extensions/upload/strapi-server');
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    NODE_ENV: 'production', AWS_BUCKET: 'example-media', AWS_REGION: 'ap-southeast-2',
    AWS_ACCESS_KEY_ID: 'dummy-id', AWS_ACCESS_SECRET: 'dummy-secret', AWS_ROOT_PATH: 'railway',
  };
  const options = { baseUrl: 'https://old.example.test', params: { Bucket: 'old' },
    s3Options: { endpoint: 'https://old.example.test' } };
  const initial = { provider: 'cloud', providerOptions: options, sizeLimit: 1234 };
  const { config } = extend({ config: { ...initial } });
  assert.equal(config.provider, 'aws-s3');
  assert.equal(config.sizeLimit, 1234);
  assert.equal(config.providerOptions.rootPath, 'railway');
  assert.equal(config.providerOptions.s3Options.params.Bucket, 'example-media');
  assert.equal(config.providerOptions.baseUrl, undefined);
  assert.equal(config.providerOptions.params, undefined);
  assert.equal(config.providerOptions.s3Options.endpoint, undefined);
  const logs = [];
  const { logUpload } = require('../src/upload/settings');
  logUpload({ config: new Map([['plugin::upload', config]]), log: { info: line => logs.push(line) } });
  assert.match(logs.join(' '), /aws-s3.*example-media.*ap-southeast-2.*railway/);
  assert.doesNotMatch(logs.join(' '), /dummy-id|dummy-secret/);
  for (const mode of ['development', 'test']) {
    process.env.NODE_ENV = mode;
    assert.deepEqual(extend({ config: { ...initial } }).config, initial);
  }
});

for (const file of ['../config/middlewares', '../config/env/production/middlewares']) {
  test(file + ' allows legacy previews and the configured S3 bucket in production', (t) => {
    const path = require.resolve(file);
    const previous = require.cache[path];
    const originalEnv = process.env;
    t.after(() => {
      process.env = originalEnv;
      delete require.cache[path];
      if (previous) require.cache[path] = previous;
    });
    process.env = { ...originalEnv, NODE_ENV: 'production', AWS_BUCKET: 'example-media', AWS_REGION: 'us-east-2' };
    delete require.cache[path];
    const stack = require(path);
    const security = stack.find((entry) => entry.name === 'strapi::security');
    const { directives } = security.config.contentSecurityPolicy;
    for (const name of ['img-src', 'media-src']) {
      assert.deepEqual(directives[name], [
        "'self'", 'data:', 'blob:', 'market-assets.strapi.io',
        'https://effortless-belief-e4074a36c5.media.strapiapp.com',
        'example-media.s3.us-east-2.amazonaws.com',
      ]);
    }
    assert.deepEqual(directives['connect-src'], ["'self'", 'https:']);
    assert.equal(directives.upgradeInsecureRequests, null);
    assert.ok(stack.includes('global::api-failure-log'));
    assert.equal(stack.find(m => m.name === 'strapi::body').config.formidable.maxFileSize, 50 * 1024 * 1024);
  });
}
