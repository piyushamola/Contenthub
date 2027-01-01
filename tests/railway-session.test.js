'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Koa = require('koa');
const server = require('../config/server');

function config(values) {
  const env = Object.assign((key, fallback) => values[key] ?? fallback, {
    int: (_, fallback) => fallback, bool: (_, fallback) => fallback, array: () => ['test'],
  });
  return server({ env });
}

test('Railway HTTPS forwarding permits a secure OAuth cookie and plain HTTP does not', async t => {
  const values = { NODE_ENV: 'production', RAILWAY_PROJECT_ID: 'test' };
  const app = new Koa({ proxy: config(values).proxy?.koa });
  app.use(ctx => {
    if (!ctx.secure) { ctx.status = 403; return; }
    ctx.cookies.set('session', 'fixture', { secure: true, httpOnly: true });
    ctx.status = 204;
  });
  const listener = app.listen(0, '127.0.0.1');
  t.after(() => listener.close());
  await require('node:events').once(listener, 'listening');
  const url = 'http://127.0.0.1:' + listener.address().port;
  const result = await fetch(url, { headers: { 'x-forwarded-proto': 'https' } });
  assert.equal(result.status, 204);
  assert.match(result.headers.get('set-cookie'), /; secure/i);
  assert.equal((await fetch(url)).status, 403);
  assert.ok(!config({ NODE_ENV: 'production' }).proxy?.koa);
  assert.ok(!config({ ...values, NODE_ENV: 'development' }).proxy?.koa);
});
