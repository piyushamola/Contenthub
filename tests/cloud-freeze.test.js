'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cloudFrozen } = require('../src/cloud-freeze');
const guard = require('../src/middlewares/cloud-freeze')();

const source = { NODE_ENV: 'production', AWS_BUCKET: 'my-moments-media', AWS_ROOT_PATH: 'strapi-cloud' };
test('only the production source is frozen', () => {
  assert.equal(cloudFrozen(source), true);
  for (const env of [{ NODE_ENV: 'test' }, { AWS_ROOT_PATH: 'railway' }, { RAILWAY_PROJECT_ID: 'test' }, { AWS_BUCKET: 'other' }]) {
    assert.equal(cloudFrozen({ ...source, ...env }), false);
  }
});

test('freeze blocks mutations before dispatch and preserves read routes', async t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...source };
  async function dispatch(method, path, allowed) {
    const headers = {};
    const ctx = { method, path, set: (k,v) => { headers[k] = v; } };
    let calls = 0;
    await guard(ctx, async () => { calls++; });
    assert.equal(calls, Number(allowed), method + ' ' + path);
    if (!allowed) {
      assert.equal(ctx.status, 503);
      assert.equal(headers['Cache-Control'], 'no-store');
      assert.equal(headers['X-Contenthub-Freeze'], 'read-only');
    }
  }
  for (const path of ['/api/auth/local/register','/api/upload','/api/celebration-payments/orders',
    '/api/celebration-payments/webhook','/api/celebration-payments/verify','/api/happy-birthdays',
    '/admin/login','/graphql','/api/birthday-stories/example/save']) await dispatch('POST',path,false);
  for (const method of ['DELETE','PUT','PATCH']) await dispatch(method,'/api/happy-birthdays/example',false);
  for (const path of ['/api/auth/email-confirmation','/api/connect/google','/api/oauth-bridge/google/callback',
    '/api/celebration-payments/status/123','/api/auth/google/callback','/api/unknown']) await dispatch('GET',path,false);
  for (const path of ['/_health','/api/happy-birthdays','/api/celebration-payments/access/example','/api/users/count']) await dispatch('GET',path,true);
  process.env.RAILWAY_PROJECT_ID = 'dummy';
  await dispatch('POST','/api/upload',true);
});
