'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const bridge = require('../src/api/oauth-bridge/controllers/oauth-bridge');
const momentsMiddleware = require('../src/middlewares/oauth-moments');

const nonce = 'm'.repeat(43);
const providerState = 'google-generated-state';

function browserContext(path, session, query = {}) {
  return {
    method: 'GET', path, session, query, params: { provider: 'google' },
    headers: {}, status: 404, location: null,
    set(name, value) { this.headers[name] = value; },
    redirect(location) { this.status = 302; this.location = location; },
    badRequest() { this.status = 400; },
  };
}

function fixture(t) {
  const original = global.strapi;
  const connected = [];
  const provider = strapiFixture(connected);
  global.strapi = provider;
  t.after(() => {
    if (original === undefined) delete global.strapi;
    else global.strapi = original;
  });

  async function runProvider(path, session, query, callback) {
    const ctx = browserContext(path, session, query);
    await momentsMiddleware({}, { strapi: provider })(ctx, () => callback(ctx));
    return ctx;
  }

  return { connected, runProvider };
}

function strapiFixture(connected) {
  return {
    config: { get: (_, fallback) => fallback },
    log: { warn() {}, error() {} },
    plugin: () => ({
      service(name) {
        if (name === 'providers') return { connect: async (provider, tokens) => { connected.push([provider, tokens]); return { id: 42 }; } };
        return { issue: ({ id }) => `fixture-jwt-${id}` };
      },
    }),
  };
}

test('the Moments bridge completes only the bound Google state on the fixed Moments origin', async (t) => {
  const { connected, runProvider } = fixture(t);
  const session = { grant: { response: { access_token: 'stale' } } };
  const start = browserContext('/oauth-bridge/google/start', session, { state: nonce, origin: 'https://untrusted.invalid' });
  bridge.start(start);
  assert.equal(start.location, '/api/connect/google?flow=celebrate-moments');
  assert.equal(start.headers['Referrer-Policy'], 'no-referrer');
  await runProvider('/api/connect/google', session, { flow: 'celebrate-moments' }, (ctx) => {
    session.grant = { provider: 'google', state: providerState };
    ctx.redirect('https://accounts.google.com/fixture');
  });
  await runProvider('/api/connect/google/callback', session, { state: providerState }, (ctx) => {
    session.grant = { response: { access_token: 'fixture-google-token' } };
    ctx.redirect('/oauth-bridge/google/callback');
  });
  const callback = browserContext('/oauth-bridge/google/callback', session);
  await bridge.callback(callback);
  const redirect = new URL(callback.location);
  assert.equal(redirect.origin + redirect.pathname, 'https://www.celebratemomentswith.me/api/auth/google/callback');
  assert.equal(redirect.searchParams.get('state'), nonce);
  assert.equal(redirect.searchParams.get('jwt'), 'fixture-jwt-42');
  assert.equal(callback.headers['Cache-Control'], 'no-store');
  assert.deepEqual(connected, [['google', { access_token: 'fixture-google-token' }]]);

  const repeated = browserContext('/oauth-bridge/google/callback', session);
  await bridge.callback(repeated);
  assert.equal(connected.length, 1);
  assert.equal(new URL(repeated.location).searchParams.has('jwt'), false);
});

test('the bridge rejects malformed state and leaves an ordinary Birthday round trip on the existing origin', async (t) => {
  const { connected, runProvider } = fixture(t);
  const session = {};
  const badStart = browserContext('/oauth-bridge/google/start', session, { state: ['bad', nonce] });
  bridge.start(badStart);
  assert.equal(badStart.status, 400);
  assert.equal(badStart.location, null);

  bridge.start(browserContext('/oauth-bridge/google/start', session, { state: nonce }));
  await runProvider('/api/connect/google', session, { flow: 'celebrate-moments' }, (ctx) => {
    session.grant = { provider: 'google', state: 'previous-moments-state' };
    ctx.redirect('https://accounts.google.com/fixture');
  });
  await runProvider('/api/connect/google', session, {}, (ctx) => {
    session.grant = { provider: 'google', state: providerState };
    ctx.redirect('https://accounts.google.com/fixture');
  });
  await runProvider('/api/connect/google/callback', session, { state: providerState }, (ctx) => {
    session.grant = { response: { access_token: 'birthday-token' } };
    ctx.redirect('/oauth-bridge/google/callback');
  });
  const birthday = browserContext('/oauth-bridge/google/callback', session);
  await bridge.callback(birthday);
  const redirect = new URL(birthday.location);
  assert.equal(redirect.origin, new URL(process.env.FRONTEND_URL || 'http://localhost:3000').origin);
  assert.equal(redirect.searchParams.has('state'), false);
  assert.deepEqual(connected, [['google', { access_token: 'birthday-token' }]]);
});

test('Moments requests cannot override the callback or reuse mismatched provider state', async (t) => {
  const { connected, runProvider } = fixture(t);
  const session = {};
  bridge.start(browserContext('/oauth-bridge/google/start', session, { state: nonce }));
  const rejectedStart = await runProvider('/api/connect/google', session, {
    flow: 'celebrate-moments', callback: 'https://untrusted.invalid',
  }, () => assert.fail('Provider must not be called for an arbitrary callback'));
  assert.equal(rejectedStart.status, 400);

  bridge.start(browserContext('/oauth-bridge/google/start', session, { state: nonce }));
  await runProvider('/api/connect/google', session, { flow: 'celebrate-moments' }, (ctx) => {
    session.grant = { provider: 'google', state: providerState };
    ctx.redirect('https://accounts.google.com/fixture');
  });
  await runProvider('/api/connect/google/callback', session, { state: 'unrelated-state' }, (ctx) => {
    session.grant = {};
    ctx.redirect('/oauth-bridge/google/callback');
  });
  const callback = browserContext('/oauth-bridge/google/callback', session);
  await bridge.callback(callback);
  const redirect = new URL(callback.location);
  assert.equal(redirect.searchParams.get('error'), 'google');
  assert.equal(redirect.searchParams.has('state'), false);
  assert.equal(connected.length, 0);
});

test('a matched Google denial returns to Moments without authenticating anyone', async (t) => {
  const { connected, runProvider } = fixture(t);
  const session = {};
  bridge.start(browserContext('/oauth-bridge/google/start', session, { state: nonce }));
  await runProvider('/api/connect/google', session, { flow: 'celebrate-moments' }, (ctx) => {
    session.grant = { provider: 'google', state: providerState };
    ctx.redirect('https://accounts.google.com/fixture');
  });
  await runProvider('/api/connect/google/callback', session, { state: providerState, error: 'access_denied' }, (ctx) => {
    session.grant = {};
    ctx.redirect('/oauth-bridge/google/callback?error=access_denied');
  });
  const callback = browserContext('/oauth-bridge/google/callback', session);
  await bridge.callback(callback);
  const redirect = new URL(callback.location);
  assert.equal(redirect.origin, 'https://www.celebratemomentswith.me');
  assert.equal(redirect.searchParams.get('state'), nonce);
  assert.equal(redirect.searchParams.get('error'), 'google');
  assert.equal(redirect.searchParams.has('jwt'), false);
  assert.equal(connected.length, 0);
});
