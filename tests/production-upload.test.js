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
  assert.notEqual(require('../config/plugins')({ env }).upload.config.provider, 'aws-s3');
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

test('production media policy allows only the configured S3 bucket alongside built-in sources', (t) => {
  const path = require.resolve('../config/env/production/middlewares');
  const previous = require.cache[path];
  t.after(() => {
    delete require.cache[path];
    if (previous) require.cache[path] = previous;
  });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, AWS_BUCKET: 'example-media', AWS_REGION: 'us-east-2' };
  delete require.cache[path];
  const stack = require(path);
  const security = stack.find((entry) => entry.name === 'strapi::security');
  const { directives } = security.config.contentSecurityPolicy;
  for (const name of ['img-src', 'media-src']) {
    assert.deepEqual(directives[name], [
      "'self'", 'data:', 'blob:', 'market-assets.strapi.io',
      'example-media.s3.us-east-2.amazonaws.com',
    ]);
  }
  assert.deepEqual(directives['connect-src'], ["'self'", 'https:']);
  assert.equal(directives.upgradeInsecureRequests, null);
  assert.ok(stack.includes('global::api-failure-log'));
});
