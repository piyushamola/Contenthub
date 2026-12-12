'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');

test('production email uses the Brevo SMTP provider', () => {
  const env = (key, fallback) => ({ BREVO_SMTP_USER: 'u', BREVO_SMTP_KEY: 'k' })[key] ?? fallback;
  const { email } = require('../config/env/production/plugins')({ env });
  assert.equal(email.config.provider, '@strapi/provider-email-nodemailer');
  assert.equal(email.config.providerOptions.auth.user, 'u');
  assert.equal(email.config.providerOptions.auth.pass, 'k');
});

test('SMTP_* variables override the provider host and credentials (e.g. AWS SES)', () => {
  const vars = { SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com', SMTP_USER: 'ses-u', SMTP_PASS: 'ses-p' };
  const env = (key, fallback) => vars[key] ?? fallback;
  const { email } = require('../config/env/production/plugins')({ env });
  assert.equal(email.config.providerOptions.host, vars.SMTP_HOST);
  assert.equal(email.config.providerOptions.auth.user, 'ses-u');
  assert.equal(email.config.providerOptions.auth.pass, 'ses-p');
});

test('payment reconciliation cron fails loudly when items fail', async () => {
  const { reconcilePendingPayments } = require('../config/cron-tasks');
  const run = (result) => reconcilePendingPayments.task({
    strapi: { service: () => ({ reconcilePending: async () => result }) },
  });
  await run({ failed: 0 });
  await assert.rejects(run({ failed: 2 }), /2 failed/);
});
