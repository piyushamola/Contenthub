'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tasks = require('../config/cron-tasks');

test('maintenance skips cron work and resumes on the next scheduled tick', async (t) => {
  const oldStart = process.env.CELEBRATION_MAINTENANCE_START;
  t.after(() => {
    if (oldStart === undefined) delete process.env.CELEBRATION_MAINTENANCE_START;
    else process.env.CELEBRATION_MAINTENANCE_START = oldStart;
  });
  const start = Date.UTC(2026, 11, 30, 23);
  let now = start - 1;
  t.mock.method(Date, 'now', () => now);
  process.env.CELEBRATION_MAINTENANCE_START = new Date(start).toISOString();
  const purge = t.mock.method(require('../src/privacy/celebration-erasure'), 'purgeRetained', async () => ({ failed: 0 }));
  const reminders = t.mock.method(require('../src/email/draft-reminders'), 'sendHighIntentDraftReminders', async () => {});
  const expire = t.mock.fn(async () => ({ failed: 0 }));
  const strapi = { service: () => ({ unpublishExpired: expire }) };
  async function tick(expected) {
    for (const job of Object.values(tasks)) await job.task({ strapi });
    for (const fn of [purge, reminders, expire]) assert.equal(fn.mock.callCount(), expected);
  }
  await tick(1);
  now = start;
  await tick(1);
  now = start + 7199999;
  await tick(1);
  now = start + 7200000;
  await tick(2);
  process.env.CELEBRATION_MAINTENANCE_START = 'invalidZ';
  await tick(3);
  delete process.env.CELEBRATION_MAINTENANCE_START;
  await tick(4);
});

test('production migration pauses without configuration and expires even after a restart', (t) => {
  const seconds = require('../src/maintenance-window');
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, NODE_ENV: 'production' };
  delete process.env.CELEBRATION_MAINTENANCE_START;
  const start = Date.parse('2026-12-31T18:37:00Z');
  assert.equal(seconds(start - 1), 0);
  assert.equal(seconds(start), 7200);
  assert.equal(seconds(start + 7199999), 1);
  assert.equal(seconds(start + 7200000), 0);
  process.env.CELEBRATION_MAINTENANCE_START = 'off';
  assert.equal(seconds(start), 0);
});
