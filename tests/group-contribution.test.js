'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const groupFactory = require('../src/api/group-contribution/services/group-contribution');
const { celebrationLockFixture } = require('./helpers/celebration-lock-fixture.cjs');

const UID = 'api::group-contribution.group-contribution';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';

function fixture(initialCelebrations = []) {
  const celebrations = initialCelebrations.map((c) => ({ ...c }));
  const contributions = [];
  const files = new Map();
  const removedFiles = [];
  let nextId = 1;

  function matches(row, where = {}) {
    return Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object') {
        if ('$eqi' in v) return String(row[k] || '').toLowerCase() === String(v.$eqi).toLowerCase();
        if ('$notNull' in v) return row[k] != null;
        if ('$in' in v) return v.$in.includes(row[k]);
        return false;
      }
      if (k === 'owner') return row.owner?.id === v;
      return row[k] === v;
    });
  }

  const strapi = {
    contentType: (uid) => ({ uid }),
    log: { warn() {}, error() {}, info() {} },
    plugin: () => ({
      service: () => ({
        remove: async (file) => { removedFiles.push(file.id); files.delete(file.id); },
      }),
    }),
    db: celebrationLockFixture({
      query: (uid) => {
        if (uid === CELEBRATION_UID) {
          return {
            findOne: async ({ where }) => celebrations.find((c) => matches(c, where)) || null,
            findMany: async ({ where }) => celebrations.filter((c) => matches(c, where)),
            updateMany: async ({ where, data }) => {
              let count = 0;
              for (const row of celebrations) {
                if (matches(row, where)) {
                  Object.assign(row, data);
                  count++;
                }
              }
              return { count };
            },
          };
        }
        if (uid === UID) {
          return {
            findOne: async ({ where }) => {
              const row = contributions.find((c) => matches(c, where)) || null;
              return row ? { ...row, photo: row.photo ? files.get(row.photo) || null : null } : null;
            },
            findMany: async ({ where }) =>
              contributions
                .filter((c) => matches(c, where))
                .map((row) => ({ ...row, photo: row.photo ? files.get(row.photo) || null : null })),
            count: async ({ where }) => contributions.filter((c) => matches(c, where)).length,
            create: async ({ data }) => {
              const row = {
                id: nextId++,
                documentId: `gc-doc-${nextId}`,
                createdAt: new Date().toISOString(),
                ...data,
              };
              contributions.push(row);
              return { ...row, photo: row.photo ? files.get(row.photo) || null : null };
            },
            update: async ({ where, data }) => {
              const row = contributions.find((c) => matches(c, where));
              if (row) Object.assign(row, data);
              return row;
            },
            delete: async ({ where }) => {
              const idx = contributions.findIndex((c) => matches(c, where));
              if (idx >= 0) contributions.splice(idx, 1);
            },
          };
        }
        if (uid === 'plugin::upload.file') {
          return {
            findOne: async ({ where }) => files.get(where.id) || null,
          };
        }
        throw new Error(`Unexpected uid ${uid}`);
      },
    }),
  };

  return { service: groupFactory({ strapi }), celebrations, contributions, files, removedFiles };
}

test('Group Celebration enable rejects Free Standard and works for Birthday Story and Firefly Garden', async () => {
  const f = fixture([
    { id: 1, documentId: 'std-doc', journeyType: 'standard', owner: { id: 10 }, publishedAt: null },
    { id: 2, documentId: 'story-doc', journeyType: 'story', storyPresentation: 'birthday-story', personname: 'Noor', hostname: 'Hina', owner: { id: 10 }, publishedAt: null },
    { id: 3, documentId: 'ff-doc', journeyType: 'story', storyPresentation: 'firefly-garden', personname: 'Kabir', hostname: 'Aarav', owner: { id: 10 }, publishedAt: null },
  ]);

  await assert.rejects(
    () => f.service.enable('std-doc', 10),
    (err) => err.status === 400 && /Birthday Story and Firefly Garden only/i.test(err.message),
  );
  await assert.rejects(() => f.service.enable('story-doc', 99), (err) => err.status === 404);

  const storyEnabled = await f.service.enable('story-doc', 10);
  assert.ok(storyEnabled.inviteToken.length >= 16);
  assert.equal(storyEnabled.presentation, 'birthday-story');
  // Calling enable again is idempotent
  assert.equal((await f.service.enable('story-doc', 10)).inviteToken, storyEnabled.inviteToken);
  // Rotating issues a fresh token
  const rotated = await f.service.enable('story-doc', 10, { rotate: true });
  assert.notEqual(rotated.inviteToken, storyEnabled.inviteToken);

  const ffEnabled = await f.service.enable('ff-doc', 10);
  assert.equal(ffEnabled.presentation, 'firefly-garden');
});

test('Zero-login invite returns safe metadata, supports idempotent submissions, moderation, locking, and photo prefix checks', async () => {
  const future = new Date(Date.now() + 7 * 86400_000).toISOString();
  const f = fixture([
    {
      id: 1, documentId: 'story-doc', customroute: 'noor-story', journeyType: 'story',
      storyPresentation: 'birthday-story', personname: 'Noor', hostname: 'Hina',
      hostemail: 'private@example.com', owner: { id: 10 }, publishedAt: null,
      premiumUnlocked: true, storyFirstPublishedAt: new Date().toISOString(), expiresAt: future,
    },
    {
      id: 2, documentId: 'story-doc', customroute: 'noor-story', journeyType: 'story',
      storyPresentation: 'birthday-story', personname: 'Noor', hostname: 'Hina',
      hostemail: 'private@example.com', owner: { id: 10 }, publishedAt: new Date().toISOString(),
      premiumUnlocked: true, storyFirstPublishedAt: new Date().toISOString(), expiresAt: future,
    },
  ]);

  const { inviteToken } = await f.service.enable('story-doc', 10);
  const invite = await f.service.getInvite(inviteToken);
  assert.equal(invite.recipientName, 'Noor');
  assert.equal(invite.hostName, 'Hina');
  assert.equal(invite.canSubmit, true);
  assert.equal('hostemail' in invite, false);
  assert.equal('customroute' in invite, false);

  // Add valid photo & foreign photo
  f.files.set(55, { id: 55, mime: 'image/webp', name: 'gc-story-doc-abc.webp', url: '/uploads/gc-story-doc-abc.webp', related: [] });
  f.files.set(99, { id: 99, mime: 'image/webp', name: 'gc-other-doc-xyz.webp', url: '/uploads/gc-other-doc-xyz.webp', related: [] });

  await assert.rejects(
    () => f.service.submitContribution(inviteToken, { authorName: 'Priya', message: 'Happy birthday Noor!', photoId: 99 }),
    (err) => err.status === 400 && /does not belong/i.test(err.message),
  );

  const key = crypto.randomUUID();
  const first = await f.service.submitContribution(inviteToken, {
    authorName: 'Priya',
    authorTag: 'Bestie',
    message: 'Wishing you the best year ahead!',
    reaction: '🎉',
    cardStyle: 'gold',
    photoId: 55,
    submissionKey: key,
  });
  assert.equal(first.contribution.authorName, 'Priya');
  assert.equal(first.contribution.photo.id, 55);
  assert.equal(first.slug, 'noor-story');

  // Idempotent retry returns the same record without duplicating
  const retry = await f.service.submitContribution(inviteToken, {
    authorName: 'Priya',
    message: 'Wishing you the best year ahead!',
    submissionKey: key,
  });
  assert.equal(retry.duplicate, true);
  assert.equal(f.contributions.length, 1);

  // Public list returns active card
  const pub = await f.service.listPublicBySlug('noor-story');
  assert.equal(pub.contributions.length, 1);

  // Hide card -> excluded from public list, still visible to organizer
  await f.service.moderate('story-doc', 10, first.contribution.id, 'hide');
  assert.equal((await f.service.listPublicBySlug('noor-story')).contributions.length, 0);
  assert.equal((await f.service.listForOwner('story-doc', 10)).contributions[0].status, 'hidden');

  // Lock submissions -> new contributor gets 403
  await f.service.setLocked('story-doc', 10, true);
  await assert.rejects(
    () => f.service.submitContribution(inviteToken, { authorName: 'Sam', message: 'Late birthday wish!' }),
    (err) => err.status === 403,
  );

  // Delete card -> removes record and cleans up unshared photo
  await f.service.moderate('story-doc', 10, first.contribution.id, 'delete');
  assert.equal(f.contributions.length, 0);
  assert.deepEqual(f.removedFiles, [55]);
});
