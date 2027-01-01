'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tasks = require('../config/cron-tasks');

test('maintenance skips cron work and resumes on the next scheduled tick', async (t) => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, NODE_ENV: 'production' };
  delete process.env.CELEBRATION_MAINTENANCE;
  const purge = t.mock.method(require('../src/privacy/celebration-erasure'), 'purgeRetained', async () => ({ failed: 0 }));
  const reminders = t.mock.method(require('../src/email/draft-reminders'), 'sendHighIntentDraftReminders', async () => {});
  const expire = t.mock.fn(async () => ({ failed: 0 }));
  const strapi = { service: () => ({ unpublishExpired: expire }) };
  async function tick(expected) {
    for (const job of Object.values(tasks)) await job.task({ strapi });
    for (const fn of [purge, reminders, expire]) assert.equal(fn.mock.callCount(), expected);
  }
  await tick(0);
  process.env.CELEBRATION_MAINTENANCE = 'invalid';
  await tick(0);
  process.env.CELEBRATION_MAINTENANCE = 'off';
  await tick(1);
  process.env.CELEBRATION_MAINTENANCE = 'on';
  await tick(1);
  process.env.NODE_ENV = 'development';
  await tick(1);
  delete process.env.CELEBRATION_MAINTENANCE;
  await tick(2);
});
