'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sendHighIntentDraftReminders,
  buildReminderEmail,
  isEligibleDraft,
  isLocalReminderWindow,
  resolveDraftTimeZone,
} = require('../src/email/draft-reminders');
const { UID: DELIVERY_UID } = require('../src/email/celebration-delivery');

const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';

test('buildReminderEmail creates tailored Story and Firefly Garden emails with resume & demo links', () => {
  const storyMail = buildReminderEmail(
    {
      documentId: 'doc-story-1',
      journeyType: 'story',
      storyPresentation: 'birthday-story',
      personname: 'Ananya',
      hostname: 'Rohan',
    },
    'https://www.wishhappybdayto.me',
  );
  assert.match(storyMail.subject, /Birthday Story for Ananya/);
  assert.equal(storyMail.resumeUrl, 'https://www.wishhappybdayto.me/create?journey=story&draft=doc-story-1');
  assert.equal(storyMail.demoUrl, 'https://www.wishhappybdayto.me/matt');
  assert.match(storyMail.html, /https:\/\/www\.wishhappybdayto\.me\/matt/);

  const fireflyMail = buildReminderEmail(
    {
      documentId: 'doc-ff-1',
      journeyType: 'story',
      storyPresentation: 'firefly-garden',
      personname: 'Kabir',
      hostname: 'Meera',
    },
    'https://www.wishhappybdayto.me',
  );
  assert.match(fireflyMail.subject, /3D Firefly Garden for Kabir/);
  assert.equal(fireflyMail.resumeUrl, 'https://www.wishhappybdayto.me/create/firefly-garden?draft=doc-ff-1');
  assert.equal(fireflyMail.demoUrl, 'https://www.wishhappybdayto.me/elena');
  assert.match(fireflyMail.html, /https:\/\/www\.wishhappybdayto\.me\/elena/);
});

test('11 PM follows the saved creator zone with country fallback and daylight saving', () => {
  const due = (draft, iso) => isLocalReminderWindow({
    ...draft, createdAt: new Date(Date.parse(iso) - 3600_000).toISOString(),
  }, Date.parse(iso));
  assert.equal(resolveDraftTimeZone({ country: 'IN' }), 'Asia/Kolkata');
  assert.equal(due({ country: 'IN' }, '2026-12-11T17:29:59Z'), false);
  assert.equal(due({ country: 'IN' }, '2026-12-11T17:30:00Z'), true);
  assert.equal(due({ country: 'IN' }, '2026-12-11T17:45:00Z'), false);
  assert.equal(due({ country: 'NP' }, '2026-12-11T17:15:00Z'), true);
  assert.equal(due({ country: 'GB' }, '2026-12-11T23:00:00Z'), true);
  assert.equal(due({ country: 'US', reminderTimeZone: 'invalid' }, '2026-12-12T04:00:00Z'), true);
  const west = { country: 'US', timezone: 'America/New_York', reminderTimeZone: 'America/Los_Angeles' };
  assert.equal(due(west, '2026-12-12T04:00:00Z'), false);
  assert.equal(due(west, '2026-12-12T07:00:00Z'), true);
  assert.equal(due(west, '2026-07-12T06:00:00Z'), true);
});

test('11 PM stays local to each draft across countries, aliases and fractional offsets', () => {
  for (const [country, reminderTimeZone, expected, utc] of [
    ['US', 'America/New_York', 'America/New_York', '2026-12-20T04:00Z'],
    ['US', 'America/Chicago', 'America/Chicago', '2026-12-20T05:00Z'],
    ['US', 'America/Denver', 'America/Denver', '2026-12-20T06:00Z'],
    ['US', 'US/Pacific', 'America/Los_Angeles', '2026-12-20T07:00Z'],
    ['US', 'Pacific/Honolulu', 'Pacific/Honolulu', '2026-12-20T09:00Z'],
    ['ca', 'America/St_Johns', 'America/St_Johns', '2026-12-20T02:30Z'],
    ['AU', 'Australia/Eucla', 'Australia/Eucla', '2026-12-19T14:15Z'],
    ['JP', 'America/Chicago', 'Asia/Tokyo', '2026-12-19T14:00Z'],
    ['AF', 'Europe/London', 'Asia/Kabul', '2026-12-19T18:30Z'],
    ['NZ', 'Pacific/Chatham', 'Pacific/Chatham', '2026-12-19T09:15Z'],
  ]) {
    const now = Date.parse(utc);
    const draft = { country, reminderTimeZone, createdAt: new Date(now - 3600_000) };
    assert.equal(resolveDraftTimeZone(draft), expected);
    assert.equal(isLocalReminderWindow(draft, now), true, expected);
    assert.equal(isLocalReminderWindow(draft, now - 3600_000), false, expected);
    assert.equal(isLocalReminderWindow({ ...draft, createdAt: new Date(now - 24 * 3600_000) }, now), false);
  }
  assert.equal(resolveDraftTimeZone({ country: 'US', reminderTimeZone: 'Asia/Tokyo',
    timezone: 'America/Phoenix' }), 'America/Phoenix');
  assert.equal(resolveDraftTimeZone({ reminderTimeZone: 'Pacific/Auckland_Invalid' }), null);
  assert.equal(resolveDraftTimeZone({ reminderTimeZone: 'Pacific/Auckland' }), 'Pacific/Auckland');
});

test('IST midnight is inclusive and 11 PM is the creation cutoff, even with a stale US zone', () => {
  const india = { country: 'IN', reminderTimeZone: 'America/New_York', timezone: 'America/Chicago' };
  const due = (createdAt, now = '2026-12-19T17:30:00Z') => isLocalReminderWindow(
    { ...india, createdAt, updatedAt: '2026-12-19T17:29:59Z' }, Date.parse(now));
  assert.equal(due('2026-12-18T18:29:59.999Z'), false);
  assert.equal(due('2026-12-18T18:30:00Z'), true);
  assert.equal(due('2026-12-19T17:29:59.999Z'), true);
  assert.equal(due('2026-12-19T17:30:00Z', '2026-12-19T17:30:30Z'), false);
  assert.equal(due('2026-12-19T17:31:00Z', '2026-12-20T17:30:00Z'), false);
  assert.equal(due('2026-12-18T19:00:00Z', '2026-12-19T04:00:00Z'), false);
  assert.equal(due('2026-12-19T10:00:00Z', '2026-12-19T17:31:00Z'), false);
  assert.equal(due(undefined), false);
  assert.equal(due('invalid'), false);
  assert.equal(resolveDraftTimeZone({}), null);
});

test('US fallback day includes local midnight but excludes the previous local date', () => {
  const now = Date.parse('2026-11-02T04:00:00Z');
  const east = { country: 'US', reminderTimeZone: 'America/New_York' };
  assert.equal(isLocalReminderWindow({ ...east, createdAt: '2026-11-01T04:00:00Z' }, now), true);
  assert.equal(isLocalReminderWindow({ ...east, createdAt: '2026-11-01T03:59:59Z' }, now), false);
});

test('only unpaid Story and Garden drafts qualify, never Free or previously published records', () => {
  const draft = { documentId: 'draft', journeyType: 'story', storyRevision: 0 };
  assert.equal(isEligibleDraft(draft), true);
  for (const patch of [{ journeyType: 'standard' }, { premiumUnlocked: true }, { publishedAt: 'today' },
    { storyFirstPublishedAt: 'earlier' }, { erasureRequestedAt: 'today' }, { storyExpiredAt: 'today' }]) {
    assert.equal(isEligibleDraft({ ...draft, ...patch }), false);
  }
});

test('only same-day drafts qualify once per document, even across pages', async () => {
  const now = Date.parse('2026-12-11T17:30:00.000Z');
  const fiveHoursAgo = new Date(now - 5 * 3600_000).toISOString();
  const tenMinutesAgo = new Date(now - 10 * 60_000).toISOString();
  const fourDaysAgo = new Date(now - 96 * 3600_000).toISOString();

  const drafts = [
    // Eligible Birthday Story (high intent, rev 4)
    {
      id: 1, documentId: 'story-high-1', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Ananya', hostname: 'Rohan', hostemail: 'rohan@gmail.com',
      owner: { id: 10, email: 'rohan@gmail.com', username: 'Rohan' },
      storyRevision: 4, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Second draft by same user (each draft is independent)
    {
      id: 2, documentId: 'story-dup-user', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Ananya', hostname: 'Rohan', hostemail: 'rohan@gmail.com',
      owner: { id: 10, email: 'rohan@gmail.com', username: 'Rohan' },
      storyRevision: 3, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Eligible Firefly Garden (rev 1 is high intent for Firefly)
    {
      id: 3, documentId: 'ff-high-1', journeyType: 'story', storyPresentation: 'firefly-garden',
      personname: 'Kabir', hostname: 'Meera', hostemail: 'meera@gmail.com',
      owner: { id: 11, email: 'meera@gmail.com', username: 'Meera' },
      storyRevision: 1, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Eligible: low-revision Birthday Story (rev 1)
    {
      id: 4, documentId: 'story-low-rev', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Low', hostname: 'User', hostemail: 'low@gmail.com',
      owner: { id: 12, email: 'low@gmail.com', username: 'Low' },
      storyRevision: 1, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Eligible: recent (< 2h)
    {
      id: 5, documentId: 'story-too-fresh', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Fresh', hostname: 'User', hostemail: 'fresh@gmail.com',
      owner: { id: 13, email: 'fresh@gmail.com', username: 'Fresh' },
      storyRevision: 5, updatedAt: tenMinutesAgo, publishedAt: null, premiumUnlocked: false,
    },
    // An older draft edited today must never qualify.
    {
      id: 6, documentId: 'story-too-old', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Old', hostname: 'User', hostemail: 'old@gmail.com',
      owner: { id: 14, email: 'old@gmail.com', username: 'Old' },
      storyRevision: 5, updatedAt: fourDaysAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Ineligible: already paid
    {
      id: 7, documentId: 'story-paid', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Paid', hostname: 'User', hostemail: 'paid@gmail.com',
      owner: { id: 15, email: 'paid@gmail.com', username: 'Paid' },
      storyRevision: 6, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: true,
    },
  ];

  drafts.push({ ...drafts[0], id: 8, documentId: 'free', journeyType: 'standard' });
  drafts.push({ ...drafts[0], id: 9, documentId: 'published-peer' });
  for (const row of drafts) {
    row.country = 'IN';
    row.createdAt = row.updatedAt;
  }
  drafts[5].updatedAt = tenMinutesAgo;
  drafts[5].storyPresentation = 'firefly-garden';
  for (let id = 10; id <= 501; id++) {
    drafts.push({ ...drafts[0], id, documentId: 'not-due-' + id, country: 'US' });
  }
  drafts.push({ ...drafts[0], id: 502, documentId: 'last-page', storyRevision: 0 });

  const deliveries = new Map();
  const sentEmails = [];
  let nextDeliveryId = 1;

  const strapi = {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    plugin: (name) => name === 'email'
      ? { service: () => ({ send: async (mail) => { sentEmails.push(mail); } }) }
      : null,
    db: {
      query: (uid) => {
        if (uid === CELEBRATION_UID) {
          return {
            findMany: async ({ where, limit }) => drafts.filter(row => row.id > where.id.$gt).slice(0, limit),
            findOne: async ({ where }) => where.id ? drafts.find(row => row.id === where.id)
              : where.documentId === 'published-peer' ? { id: 999 } : null,
          };
        }
        assert.equal(uid, DELIVERY_UID);
        return {
          findMany: async () => [...deliveries.values()],
          findOne: async ({ where }) => deliveries.get(where.celebrationDocumentId) || null,
          create: async ({ data }) => {
            const row = { id: nextDeliveryId++, ...data };
            deliveries.set(data.celebrationDocumentId, row);
            return row;
          },
          update: async ({ where, data }) => {
            for (const [k, v] of deliveries.entries()) {
              if (v.id === where.id) deliveries.set(k, { ...v, ...data });
            }
          },
        };
      },
    },
  };

  const firstRun = await sendHighIntentDraftReminders(strapi, { now, delayMs: 0 });
  assert.equal(firstRun.sent, 6);
  assert.equal(deliveries.has('draft-reminder:story-too-old'), false);
  assert.equal(firstRun.failed, 0);
  assert.deepEqual(sentEmails.map(m => m.to), drafts.filter(row => row.id <= 5 || row.id === 502).map(row => row.owner.email));
  assert.match(sentEmails[0].html, /\/matt/);
  assert.match(sentEmails[2].html, /\/elena/);
  assert.equal(deliveries.has('draft-reminder:free'), false);
  assert.equal(deliveries.has('draft-reminder:published-peer'), false);
  assert.equal(deliveries.get('draft-reminder:last-page').deliveryStatus, 'sent');
  const secondRun = await sendHighIntentDraftReminders(strapi, { now, delayMs: 0 });
  assert.equal(secondRun.sent, 0);
  assert.equal(sentEmails.length, 6);
  assert.equal(deliveries.get('draft-reminder:story-high-1').deliveryStatus, 'sent');
  assert.equal(deliveries.get('draft-reminder:ff-high-1').deliveryStatus, 'sent');
});
