'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { REPLY_TO, applyAuthReplyTo } = require('../src/email/settings');

test('auth Reply-To is repaired even when the sender address is already correct', () => {
  const settings = {
    email_confirmation: { options: { from: { email: 'sender@example.test' }, response_email: '' } },
    reset_password: { options: { from: { email: 'sender@example.test' }, response_email: 'old@example.test' } },
  };
  assert.equal(applyAuthReplyTo(settings), true);
  for (const value of Object.values(settings)) {
    assert.equal(value.options.response_email, REPLY_TO);
    assert.equal(value.options.from.email, 'sender@example.test');
  }
  assert.equal(applyAuthReplyTo(settings), false);
});

test('all email provider environments use the support Reply-To address', () => {
  for (const path of ['../config/plugins', '../config/env/production/plugins', '../config/env/development/plugins']) {
    const config = require(path)({ env: (_key, fallback) => fallback });
    assert.equal(config.email.config.settings.defaultReplyTo, REPLY_TO);
  }
});

test('Google OAuth bridge signs in an existing local account when Google verifies the same email', async () => {
  const oauthBridge = require('../src/api/oauth-bridge/controllers/oauth-bridge');
  let redirectedTo = null;
  let updatedData = null;
  const existingUser = { id: 42, email: 'existing@example.test', provider: 'local', confirmed: false, blocked: false };
  const previousStrapi = global.strapi;
  global.strapi = {
    store: () => ({ get: async () => ({ google: {} }) }),
    plugin: () => ({
      service: (name) => {
        if (name === 'providers') {
          return { connect: async () => { throw new Error('Email is already taken.'); } };
        }
        if (name === 'providers-registry') {
          return { run: async () => ({ email: 'Existing@Example.Test', username: 'Existing User' }) };
        }
        if (name === 'jwt') {
          return { issue: ({ id }) => `jwt-for-${id}` };
        }
        throw new Error(`Unexpected service: ${name}`);
      },
    }),
    db: {
      query: () => ({
        findOne: async () => existingUser,
        update: async ({ data }) => {
          updatedData = data;
          return { ...existingUser, ...data };
        },
      }),
    },
    log: { warn: () => {}, error: () => {} },
  };
  try {
    const ctx = {
      params: { provider: 'google' },
      session: { grant: { response: { access_token: 'google-token' } } },
      redirect: (url) => { redirectedTo = url; },
    };
    await oauthBridge.callback(ctx);
    assert.deepEqual(updatedData, { confirmed: true });
    assert.match(redirectedTo, /\/api\/auth\/google\/callback\?jwt=jwt-for-42$/);
    assert.deepEqual(ctx.session.grant, {});
  } finally {
    global.strapi = previousStrapi;
  }
});
