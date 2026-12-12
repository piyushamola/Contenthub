'use strict';

const crypto = require('node:crypto');
const { createCoreService } = require('@strapi/strapi').factories;
const { withCelebrationLock } = require('../../happy-birthday/utils/celebration-lock');
const { BIRTHDAY_STORY, FIREFLY_GARDEN, storyExpired } = require('../../happy-birthday/utils/birthday-story');
const { isBeforeTrigger } = require('../../happy-birthday/utils/celebration-schedule');

const UID = 'api::group-contribution.group-contribution';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';
const MAX_CONTRIBUTIONS = 50;
const CARD_STYLES = new Set(['rose', 'gold', 'mint', 'lavender', 'sky']);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

function cleanText(value, maxLen) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLen);
}

function newInviteToken() {
  return crypto.randomBytes(16).toString('base64url');
}

function contributionUploadPrefix(documentId) {
  return `gc-${documentId}-`;
}

function serializeContribution(row, includeStatus = false) {
  const photo = row.photo && typeof row.photo === 'object' && row.photo.url
    ? { id: row.photo.id, url: row.photo.url, name: row.photo.name || '' }
    : null;
  return {
    id: row.id,
    documentId: row.documentId,
    authorName: row.authorName,
    authorTag: row.authorTag || '',
    message: row.message,
    reaction: row.reaction || '',
    cardStyle: CARD_STYLES.has(row.cardStyle) ? row.cardStyle : 'rose',
    photo,
    createdAt: row.createdAt,
    ...(includeStatus ? { status: row.contributionStatus || 'active' } : {}),
  };
}

function resolveRecipientName(entry) {
  return (
    cleanText(entry?.storyContent?.forName, 80) ||
    cleanText(entry?.storyPublishedContent?.forName, 80) ||
    cleanText(entry?.personname, 80) ||
    'Birthday Star'
  );
}

function resolveHostName(entry) {
  return (
    cleanText(entry?.storyContent?.hostName, 80) ||
    cleanText(entry?.storyPublishedContent?.hostName, 80) ||
    cleanText(entry?.hostname, 80) ||
    'Your Host'
  );
}

function isContributionWindowOpen(entry, now = Date.now()) {
  if (!entry || entry.journeyType !== 'story') return false;
  if (entry.erasureRequestedAt || entry.celebrationStatus === 'paused') return false;
  if (storyExpired(entry, now)) return false;
  return true;
}

module.exports = createCoreService(UID, ({ strapi }) => ({
  MAX_CONTRIBUTIONS,
  contributionUploadPrefix,

  async findOwnedPaidCelebration(documentId, ownerId, allowAdmin = false) {
    if (!documentId || typeof documentId !== 'string') fail('Celebration not found', 404);
    const normalizedOwner = Number.isInteger(ownerId) && ownerId > 0 ? ownerId : null;
    if (!normalizedOwner) fail('Login required', 401);

    const entry = await strapi.db.query(CELEBRATION_UID).findOne({
      where: { documentId, publishedAt: null },
      populate: { owner: { select: ['id'] } },
    });
    if (!entry || entry.erasureRequestedAt) fail('Celebration not found', 404);
    if (!allowAdmin && entry.owner?.id !== normalizedOwner) fail('Celebration not found', 404);
    if (entry.journeyType !== 'story') {
      fail('Group Celebration is available for Birthday Story and Firefly Garden only', 400);
    }
    return entry;
  },

  async enable(documentId, ownerId, { rotate = false } = {}) {
    return withCelebrationLock(strapi, documentId, async () => {
      const entry = await this.findOwnedPaidCelebration(documentId, ownerId);
      if (storyExpired(entry)) fail('This celebration has expired', 410);

      let token = entry.groupInviteToken;
      if (!token || rotate) {
        token = newInviteToken();
        await strapi.db.query(CELEBRATION_UID).updateMany({
          where: { documentId },
          data: { groupInviteToken: token },
        });
      }

      const count = await strapi.db.query(UID).count({
        where: { celebrationDocumentId: documentId },
      });

      return {
        documentId,
        inviteToken: token,
        locked: Boolean(entry.groupContributionsLocked),
        count,
        maxContributions: MAX_CONTRIBUTIONS,
        presentation: entry.storyPresentation === FIREFLY_GARDEN ? FIREFLY_GARDEN : BIRTHDAY_STORY,
      };
    });
  },

  async setLocked(documentId, ownerId, locked) {
    if (typeof locked !== 'boolean') fail('Choose true or false for locked state', 400);
    return withCelebrationLock(strapi, documentId, async () => {
      const entry = await this.findOwnedPaidCelebration(documentId, ownerId);
      await strapi.db.query(CELEBRATION_UID).updateMany({
        where: { documentId },
        data: { groupContributionsLocked: locked },
      });
      return {
        documentId,
        inviteToken: entry.groupInviteToken || null,
        locked,
        slug: entry.storyFirstPublishedAt ? entry.customroute : null,
      };
    });
  },

  async listForOwner(documentId, ownerId, allowAdmin = false) {
    const entry = await this.findOwnedPaidCelebration(documentId, ownerId, allowAdmin);
    const rows = await strapi.db.query(UID).findMany({
      where: { celebrationDocumentId: documentId },
      populate: { photo: true },
      orderBy: { createdAt: 'desc' },
      limit: MAX_CONTRIBUTIONS + 5,
    });
    return {
      documentId,
      inviteToken: entry.groupInviteToken || null,
      locked: Boolean(entry.groupContributionsLocked),
      presentation: entry.storyPresentation === FIREFLY_GARDEN ? FIREFLY_GARDEN : BIRTHDAY_STORY,
      maxContributions: MAX_CONTRIBUTIONS,
      contributions: rows.map((row) => serializeContribution(row, true)),
    };
  },

  async moderate(documentId, ownerId, contributionId, action) {
    if (!['hide', 'show', 'delete'].includes(action)) fail('Invalid moderation action', 400);
    const numericId = Number(contributionId);
    if (!Number.isInteger(numericId) || numericId <= 0) fail('Contribution not found', 404);

    return withCelebrationLock(strapi, documentId, async () => {
      const entry = await this.findOwnedPaidCelebration(documentId, ownerId);
      const row = await strapi.db.query(UID).findOne({
        where: { id: numericId, celebrationDocumentId: documentId },
        populate: { photo: true },
      });
      if (!row) fail('Contribution not found', 404);

      const publishedSlug = entry.storyFirstPublishedAt ? entry.customroute : null;

      if (action === 'delete') {
        const photoId = row.photo?.id || null;
        await strapi.db.query(UID).delete({ where: { id: row.id } });
        if (photoId) {
          try {
            const file = await strapi.db.query('plugin::upload.file').findOne({
              where: { id: photoId },
              populate: { related: true },
            });
            if (file && (!file.related || file.related.length === 0)) {
              await strapi.plugin('upload').service('upload').remove(file);
            }
          } catch (err) {
            strapi.log?.warn?.(`Could not remove deleted group-contribution photo ${photoId}:`, err);
          }
        }
        return { deleted: true, id: row.id, slug: publishedSlug };
      }

      const nextStatus = action === 'hide' ? 'hidden' : 'active';
      await strapi.db.query(UID).update({
        where: { id: row.id },
        data: { contributionStatus: nextStatus },
      });
      return { id: row.id, status: nextStatus, slug: publishedSlug };
    });
  },

  async getInvite(token) {
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (!TOKEN_PATTERN.test(cleanToken)) fail('Invite link not found', 404);

    const entry = await strapi.db.query(CELEBRATION_UID).findOne({
      where: { groupInviteToken: cleanToken, publishedAt: null },
    });
    if (!entry || !isContributionWindowOpen(entry)) {
      fail('This group invite link is no longer active', 404);
    }

    const count = await strapi.db.query(UID).count({
      where: { celebrationDocumentId: entry.documentId },
    });
    const full = count >= MAX_CONTRIBUTIONS;
    const locked = Boolean(entry.groupContributionsLocked);

    return {
      documentId: entry.documentId,
      recipientName: resolveRecipientName(entry),
      hostName: resolveHostName(entry),
      presentation: entry.storyPresentation === FIREFLY_GARDEN ? FIREFLY_GARDEN : BIRTHDAY_STORY,
      locked,
      full,
      canSubmit: !locked && !full,
      contributionCount: count,
      maxContributions: MAX_CONTRIBUTIONS,
    };
  },

  async submitContribution(token, input = {}) {
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (!TOKEN_PATTERN.test(cleanToken)) fail('Invite link not found', 404);

    const entryMeta = await strapi.db.query(CELEBRATION_UID).findOne({
      where: { groupInviteToken: cleanToken, publishedAt: null },
      select: ['documentId'],
    });
    if (!entryMeta?.documentId) fail('This group invite link is no longer active', 404);

    const authorName = cleanText(input.authorName, 80);
    const authorTag = cleanText(input.authorTag, 40);
    const message = cleanText(input.message, 600);
    const reaction = cleanText(input.reaction, 32);
    const cardStyle = CARD_STYLES.has(input.cardStyle) ? input.cardStyle : 'rose';
    const submissionKey = typeof input.submissionKey === 'string' && UUID_PATTERN.test(input.submissionKey.trim())
      ? input.submissionKey.trim().toLowerCase()
      : crypto.randomUUID();
    const photoId = Number.isInteger(input.photoId) && input.photoId > 0 ? input.photoId : null;

    if (authorName.length < 1) fail('Please add your name', 400);
    if (message.length < 4) fail('Please write a birthday message (at least 4 characters)', 400);

    return withCelebrationLock(strapi, entryMeta.documentId, async () => {
      const entry = await strapi.db.query(CELEBRATION_UID).findOne({
        where: { documentId: entryMeta.documentId, publishedAt: null },
      });
      if (!entry || entry.groupInviteToken !== cleanToken || !isContributionWindowOpen(entry)) {
        fail('This group invite link is no longer active', 404);
      }

      // Idempotent retry check
      const existing = await strapi.db.query(UID).findOne({
        where: { submissionKey },
        populate: { photo: true },
      });
      if (existing) {
        if (existing.celebrationDocumentId !== entry.documentId) {
          fail('Invalid submission key', 400);
        }
        return {
          contribution: serializeContribution(existing, false),
          slug: entry.storyFirstPublishedAt ? entry.customroute : null,
          duplicate: true,
        };
      }

      if (entry.groupContributionsLocked) {
        fail('The organizer has closed new messages for this celebration', 403);
      }

      const count = await strapi.db.query(UID).count({
        where: { celebrationDocumentId: entry.documentId },
      });
      if (count >= MAX_CONTRIBUTIONS) {
        fail(`This celebration has reached its limit of ${MAX_CONTRIBUTIONS} group messages`, 409);
      }

      if (photoId) {
        const file = await strapi.db.query('plugin::upload.file').findOne({
          where: { id: photoId },
          select: ['id', 'mime', 'name'],
        });
        if (!file || !String(file.mime || '').startsWith('image/')) {
          fail('Uploaded photo is invalid', 400);
        }
        const expectedPrefix = contributionUploadPrefix(entry.documentId);
        if (!String(file.name || '').startsWith(expectedPrefix)) {
          fail('Uploaded photo does not belong to this invitation', 400);
        }
      }

      const created = await strapi.db.query(UID).create({
        data: {
          celebrationDocumentId: entry.documentId,
          authorName,
          authorTag,
          message,
          reaction,
          cardStyle,
          ...(photoId ? { photo: photoId } : {}),
          contributionStatus: 'active',
          submissionKey,
        },
        populate: { photo: true },
      });

      return {
        contribution: serializeContribution(created, false),
        slug: entry.storyFirstPublishedAt ? entry.customroute : null,
      };
    });
  },

  async listPublicBySlug(slug) {
    const cleanSlug = typeof slug === 'string' ? slug.trim() : '';
    if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(cleanSlug)) return { contributions: [] };

    const matches = await strapi.db.query(CELEBRATION_UID).findMany({
      where: { customroute: { $eqi: cleanSlug }, publishedAt: { $notNull: true } },
      select: [
        'documentId',
        'customroute',
        'journeyType',
        'storyPresentation',
        'premiumUnlocked',
        'celebrationStatus',
        'triggerAt',
        'expiresAt',
        'storyFirstPublishedAt',
        'storyExpiredAt',
        'erasureRequestedAt',
      ],
      limit: 5,
    });
    const entry = matches.find((item) => item.customroute === cleanSlug) || matches[0];
    if (
      !entry ||
      entry.journeyType !== 'story' ||
      !entry.premiumUnlocked ||
      entry.erasureRequestedAt ||
      entry.celebrationStatus === 'paused' ||
      storyExpired(entry) ||
      isBeforeTrigger(entry.triggerAt)
    ) {
      return { contributions: [] };
    }

    const rows = await strapi.db.query(UID).findMany({
      where: {
        celebrationDocumentId: entry.documentId,
        contributionStatus: 'active',
      },
      populate: { photo: true },
      orderBy: { createdAt: 'asc' },
      limit: MAX_CONTRIBUTIONS,
    });

    return {
      contributions: rows.map((row) => serializeContribution(row, false)),
    };
  },
}));
