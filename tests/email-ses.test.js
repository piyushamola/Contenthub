'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const production = require('../config/env/production/plugins');

const values = {
  SES_ENABLED: 'true',
  SES_REGION: 'ap-south-1',
  SES_SMTP_USER: 'dummy-user',
  SES_SMTP_PASSWORD: 'dummy-password',
  EMAIL_DEFAULT_FROM: 'WishHappyBday <hello@example.test>',
};

function config(vars) {
  return production({ env: (key, fallback) => vars[key] ?? fallback }).email.config;
}

test('SES requires encrypted SMTP with regional credentials and keeps support replies', () => {
  const { provider, providerOptions, settings } = config(values);
  assert.equal(provider, '@strapi/provider-email-nodemailer');
  assert.equal(providerOptions.host, 'email-smtp.ap-south-1.amazonaws.com');
  assert.equal(providerOptions.port, 587);
  assert.equal(providerOptions.secure, false);
  assert.equal(providerOptions.requireTLS, true);
  assert.deepEqual(providerOptions.auth, { user: 'dummy-user', pass: 'dummy-password' });
  assert.equal(settings.defaultFrom, values.EMAIL_DEFAULT_FROM);
  assert.equal(settings.defaultReplyTo, 'wishhappybday@gmail.com');
  const other = config({ ...values, SES_REGION: 'us-east-1', EMAIL_DEFAULT_FROM: 'hello@example.test' });
  assert.equal(other.providerOptions.host, 'email-smtp.us-east-1.amazonaws.com');
  assert.equal(other.settings.defaultFrom, 'hello@example.test');
});

test('disabled SES keeps the Cloud provider even with staged credentials', () => {
  for (const vars of [{}, { ...values, SES_ENABLED: 'false' }]) {
    assert.deepEqual(config(vars), {
      settings: { defaultFrom: 'wishhappybday@gmail.com', defaultReplyTo: 'wishhappybday@gmail.com' },
    });
  }
});

test('rejects incomplete or malformed SES settings without exposing credentials', () => {
  for (const key of Object.keys(values)) {
    assert.throws(() => config({ ...values, [key]: ' ' }), new RegExp(key));
  }
  assert.throws(() => config({ ...values, SES_REGION: 'us-east-1.example.test' }), /SES_REGION/);
  for (const sender of ['bad', 'a@example.test, b@example.test', 'a@example.test\r\nBcc: b@example.test']) {
    assert.throws(() => config({ ...values, EMAIL_DEFAULT_FROM: sender }), /EMAIL_DEFAULT_FROM/);
  }
});

test('Mail Manager uses the assigned endpoint with mandatory STARTTLS', () => {
  const host = 'example123.abcd.mail-manager-smtp.amazonaws.com';
  const options = config({ ...values, SES_REGION: 'ap-southeast-2', SES_SMTP_HOST: host }).providerOptions;
  assert.equal(options.host, host);
  assert.equal(options.port, 587);
  assert.equal(options.requireTLS, true);
  assert.equal(options.secure, false);
  assert.deepEqual(options.auth, { user: values.SES_SMTP_USER, pass: values.SES_SMTP_PASSWORD });
  for (const invalid of ['', 'http://' + host, host + ':587', host + '.example.org', 'localhost']) {
    assert.throws(() => config({ ...values, SES_SMTP_HOST: invalid }), /SES_SMTP_HOST/);
  }
});
