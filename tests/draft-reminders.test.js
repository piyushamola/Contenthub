'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sendHighIntentDraftReminders,
  buildReminderEmail,
  isHighIntentDraft,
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

test('isLocalReminderWindow matches 11:30 PM – 11:44 PM in each country timezone', () => {
  // 18:00 UTC = 23:30 IST (IN), 13:00 EST (US), 18:00 GMT (GB)
  const istWindow = Date.parse('2026-12-11T18:00:00.000Z');
  assert.equal(resolveDraftTimeZone({ country: 'IN' }), 'Asia/Kolkata');
  assert.equal(isLocalReminderWindow({ country: 'IN' }, istWindow), true);
  assert.equal(isLocalReminderWindow({ country: 'US' }, istWindow), false);
  assert.equal(isLocalReminderWindow({ country: 'GB' }, istWindow), false);

  // 17:45 UTC = 23:30 NPT (NP), 23:15 IST (IN -> not yet 23:30)
  const nepalWindow = Date.parse('2026-12-11T17:45:00.000Z');
  assert.equal(isLocalReminderWindow({ country: 'NP' }, nepalWindow), true);
  assert.equal(isLocalReminderWindow({ country: 'IN' }, nepalWindow), false);

  // 04:30 UTC = 23:30 EST (US New York)
  const usEastWindow = Date.parse('2026-12-12T04:30:00.000Z');
  assert.equal(isLocalReminderWindow({ country: 'US' }, usEastWindow), true);
  assert.equal(isLocalReminderWindow({ country: 'US', timezone: 'America/Los_Angeles' }, usEastWindow), false);

  // 23:30 UTC = 23:30 GMT (GB)
  const ukWindow = Date.parse('2026-12-11T23:30:00.000Z');
  assert.equal(isLocalReminderWindow({ country: 'GB' }, ukWindow), true);
});

test('sendHighIntentDraftReminders emails only recent high-intent unpaid drafts once and deduplicates per user', async () => {
  const now = Date.parse('2026-12-11T18:00:00.000Z'); // 11:30 PM IST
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
    // Second draft by same user (should be deduplicated in the same run)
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
    // Ineligible: low-intent Birthday Story (rev 1)
    {
      id: 4, documentId: 'story-low-rev', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Low', hostname: 'User', hostemail: 'low@gmail.com',
      owner: { id: 12, email: 'low@gmail.com', username: 'Low' },
      storyRevision: 1, updatedAt: fiveHoursAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Ineligible: too recent (< 2h)
    {
      id: 5, documentId: 'story-too-fresh', journeyType: 'story', storyPresentation: 'birthday-story',
      personname: 'Fresh', hostname: 'User', hostemail: 'fresh@gmail.com',
      owner: { id: 13, email: 'fresh@gmail.com', username: 'Fresh' },
      storyRevision: 5, updatedAt: tenMinutesAgo, publishedAt: null, premiumUnlocked: false,
    },
    // Ineligible: too old (> 72h)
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

  assert.equal(isHighIntentDraft(drafts[0], now), true);
  assert.equal(isHighIntentDraft(drafts[3], now), false);
  assert.equal(isHighIntentDraft(drafts[4], now), false);
  assert.equal(isHighIntentDraft(drafts[5], now), false);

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
            findMany: async () => drafts,
            findOne: async () => null,
          };
        }
        assert.equal(uid, DELIVERY_UID);
        return {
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

  const firstRun = await sendHighIntentDraftReminders(strapi, { now });
  assert.equal(firstRun.sent, 2);
  assert.equal(firstRun.failed, 0);
  assert.deepEqual(sentEmails.map((m) => m.to), ['rohan@gmail.com', 'meera@gmail.com']);
  assert.match(sentEmails[0].html, /\/matt/);
  assert.match(sentEmails[1].html, /\/elena/);

  // Re-running must never resend to already-reminded drafts!
  const secondRun = await sendHighIntentDraftReminders(strapi, { now });
  assert.equal(secondRun.sent, 1); // Only story-dup-user (which was deduplicated in run 1) could now qualify; story-high-1 & ff-high-1 are permanently claimed!
  assert.equal(sentEmails.length, 3);
  assert.equal(deliveries.get('draft-reminder:story-high-1').deliveryStatus, 'sent');
  assert.equal(deliveries.get('draft-reminder:ff-high-1').deliveryStatus, 'sent');
});
