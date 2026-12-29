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
  assert.equal(settings.defaultReplyTo, 'hello@wishhappybdayto.me');
  const other = config({ ...values, SES_REGION: 'us-east-1', EMAIL_DEFAULT_FROM: 'hello@example.test' });
  assert.equal(other.providerOptions.host, 'email-smtp.us-east-1.amazonaws.com');
  assert.equal(other.settings.defaultFrom, 'hello@example.test');
});

test('disabled SES keeps the Cloud provider even with staged credentials', () => {
  for (const vars of [{}, { ...values, SES_ENABLED: 'false' }]) {
    assert.deepEqual(config(vars), {
      settings: { defaultFrom: 'hello@wishhappybdayto.me', defaultReplyTo: 'hello@wishhappybdayto.me' },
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

const { registerEmail } = require('../src/email/provider');

function cloudRuntime() {
  const config = new Map([['plugin::email', {
    provider: 'strapi-provider-email-strapi-cloud',
    providerOptions: { apiKey: 'cloud-secret', host: 'relay.example.test' },
    settings: { defaultFrom: 'old@example.test', testAddress: 'test@example.test' },
  }]]);
  const logs = [];
  return { strapi: { config, log: { info: line => logs.push(line) } }, logs };
}

test('registration replaces Cloud transport before bootstrap without leaking credentials', () => {
  const runtime = cloudRuntime();
  const host = 'example123.abcd.mail-manager-smtp.amazonaws.com';
  const vars = { ...values, NODE_ENV: 'production', SES_REGION: 'ap-southeast-2', SES_SMTP_HOST: host };
  registerEmail(runtime, vars);
  const active = runtime.strapi.config.get('plugin::email');
  assert.equal(active.provider, '@strapi/provider-email-nodemailer');
  assert.deepEqual(active.providerOptions, config(vars).providerOptions);
  assert.equal(active.providerOptions.host, host);
  assert.equal(active.settings.defaultFrom, values.EMAIL_DEFAULT_FROM);
  assert.equal(active.settings.defaultReplyTo, 'hello@wishhappybdayto.me');
  assert.equal(active.settings.testAddress, 'test@example.test');
  assert.match(runtime.logs.join(' '), /Mail Manager/);
  for (const secret of ['cloud-secret', host, values.SES_SMTP_USER, values.SES_SMTP_PASSWORD]) {
    assert.ok(!runtime.logs.join(' ').includes(secret));
  }
});

test('registration preserves existing transport when disabled or outside production', () => {
  for (const vars of [{ NODE_ENV: 'production' }, { NODE_ENV: 'production', SES_ENABLED: 'false' },
    { ...values, NODE_ENV: 'development' }, { ...values, NODE_ENV: 'test' }]) {
    const runtime = cloudRuntime();
    const before = structuredClone(runtime.strapi.config);
    registerEmail(runtime, vars);
    assert.deepEqual(runtime.strapi.config, before);
  }
});

test('explicit SES activation with incomplete runtime credentials fails before transport creation', () => {
  const runtime = cloudRuntime();
  assert.throws(() => registerEmail(runtime, {
    ...values, NODE_ENV: 'production', SES_SMTP_PASSWORD: '',
  }), /SES_SMTP_PASSWORD/);
  assert.equal(runtime.strapi.config.get('plugin::email').provider, 'strapi-provider-email-strapi-cloud');
});

const apiValues = {
  NODE_ENV: 'production',
  SES_ENABLED: 'true',
  SES_TRANSPORT: 'api',
  SES_REGION: 'ap-south-1',
  SES_ACCESS_KEY_ID: 'dummy-api-key',
  SES_SECRET_ACCESS_KEY: 'dummy-api-secret',
  EMAIL_DEFAULT_FROM: values.EMAIL_DEFAULT_FROM,
};

test('SES API requires its own credentials and rejects unknown transport names', () => {
  for (const key of ['SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'SES_REGION']) {
    assert.throws(() => config({ ...values, ...apiValues, [key]: ' ', AWS_ACCESS_KEY_ID: 's3-id',
      AWS_ACCESS_SECRET: 's3-secret' }), new RegExp(key));
  }
  assert.throws(() => config({ ...apiValues, SES_TRANSPORT: 'httpss' }), /SES_TRANSPORT/);
});

test('Strapi uses SES v2 SendEmail with the existing sender and no SMTP fallback', async (t) => {
  const runtime = cloudRuntime();
  registerEmail(runtime, { ...apiValues, SES_SMTP_HOST: 'ignored', SES_SMTP_PASSWORD: 'old-password' });
  const active = runtime.strapi.config.get('plugin::email');
  assert.equal(active.providerOptions.host, undefined);
  assert.equal(active.providerOptions.auth, undefined);
  assert.equal(active.settings.testAddress, 'test@example.test');
  assert.match(runtime.logs.join(' '), /SES API.*ap-south-1/);
  assert.doesNotMatch(runtime.logs.join(' '), /dummy-api|old-password|cloud-secret/);

  const { SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const client = active.providerOptions.SES.sesClient;
  assert.equal(await client.config.region(), 'ap-south-1');
  const sent = t.mock.method(client, 'send', async () => ({ MessageId: 'fixture' }));
  const provider = require(active.provider).init(active.providerOptions, active.settings);
  const message = { to: 'recipient@example.test', subject: 'Account confirmation',
    text: 'Confirm account', html: '<p>Confirm account</p>' };
  await provider.send(message);
  const command = sent.mock.calls[0].arguments[0];
  assert.ok(command instanceof SendEmailCommand);
  assert.deepEqual(command.input.Destination.ToAddresses, [message.to]);
  const raw = Buffer.from(command.input.Content.Raw.Data).toString();
  assert.ok(raw.includes('From: ' + apiValues.EMAIL_DEFAULT_FROM));
  assert.ok(raw.includes('Reply-To: ' + active.settings.defaultReplyTo));
  assert.ok(raw.includes(message.html));
  sent.mock.mockImplementation(async () => { throw new Error('AccessDenied'); });
  await assert.rejects(provider.send(message), /AccessDenied/);
  assert.equal(sent.mock.callCount(), 2);
});
