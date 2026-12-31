'use strict';
const blockCreation = require('../utils/creation-maintenance');

/**
 * happy-birthday controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const isServerToken = require('../policies/story-server');
const { isInternalStoryDraftLink, RESERVED } = require('../utils/birthday-story');
const { presentSchedule, resolveTrigger } = require('../utils/celebration-schedule');
const { eraseOwnedCelebration } = require('../../../privacy/regional-celebration-erasure');
const { withCelebrationLock } = require('../utils/celebration-lock');

function applyTriggerTime(data) {
  if (!data || typeof data !== 'object') return null;
  const localTime = typeof data.triggerLocal === 'string' ? data.triggerLocal.trim() : '';
  const browserTimeZone = data.browserTimeZone;
  delete data.triggerLocal;
  delete data.browserTimeZone;
  if (!localTime) return null;
  const resolved = resolveTrigger({
    country: data.country,
    browserTimeZone,
    localTime,
  });
  if (resolved.error) return resolved.error;
  data.triggerAt = resolved.triggerAt;
  data.timezone = resolved.timezone;
  data.expiresAt = resolved.expiresAt;
  return null;
}
const UID = 'api::happy-birthday.happy-birthday';

const DASHBOARD_POPULATE = {
  images: { select: ['id', 'url', 'name'] },
  owner: { select: ['id', 'username', 'displayName', 'email'] },
};

const DEFAULT_PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 50;
const visibleDashboardRows = { publishedAt: null };


function parsePagination(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number.parseInt(query.pageSize, 10) || DEFAULT_PAGE_SIZE),
  );
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
  return { page, pageSize, search };
}

async function findDashboardPage(strapi, where, { page, pageSize }) {
  const [entries, total] = await Promise.all([
    strapi.db.query(UID).findMany({
      where,
      populate: DASHBOARD_POPULATE,
      orderBy: { createdAt: 'desc' },
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    strapi.db.query(UID).count({ where }),
  ]);

  const published = entries.length ? await strapi.db.query(UID).findMany({
    where: { documentId: { $in: entries.map(entry => entry.documentId) }, publishedAt: { $notNull: true } }, select: ['documentId'],
  }) : [];
  const publishedDocuments = new Set(published.map(entry => entry.documentId));
  const storyDocIds = entries.filter(entry => entry.journeyType === 'story').map(entry => entry.documentId);
  const groupCounts = new Map();
  if (storyDocIds.length) {
    const groupQuery = strapi.db.query('api::group-contribution.group-contribution');
    if (groupQuery && typeof groupQuery.findMany === 'function') {
      const groupRows = await groupQuery.findMany({
        where: { celebrationDocumentId: { $in: storyDocIds }, contributionStatus: 'active' },
        select: ['celebrationDocumentId'],
      }).catch(() => []);
      for (const row of groupRows || []) {
        groupCounts.set(row.celebrationDocumentId, (groupCounts.get(row.celebrationDocumentId) || 0) + 1);
      }
    }
  }
  return {
    data: entries.map(entry => serializeForDashboard({
      ...entry,
      hasPublishedVersion: publishedDocuments.has(entry.documentId),
      groupContributionCount: groupCounts.get(entry.documentId) || 0,
    })),
    meta: {
      pagination: {
        page,
        pageSize,
        total,
        pageCount: Math.max(1, Math.ceil(total / pageSize)),
      },
    },
  };
}

function serializeForDashboard(entry) {
  if (!entry) return null;
  const engagement = entry.storyAssetMetadata?.__engagement && typeof entry.storyAssetMetadata.__engagement === 'object'
    ? entry.storyAssetMetadata.__engagement
    : {};
  return {
    id: entry.id,
    documentId: entry.documentId,
    personname: entry.personname,
    customroute: entry.customroute,
    // A Story draft needs a unique internal route in Strapi before its creator
    // chooses a public link. Keep that implementation detail out of the UI.
    storyLinkName: entry.journeyType === 'story'
      ? isInternalStoryDraftLink(entry) ? '' : entry.storyContent?.slug || ''
      : null,
    hostname: entry.hostname,
    hostemail: entry.hostemail,
    // Exposed as `status` in the API response for a simpler client shape,
    // even though the underlying attribute is `celebrationStatus` (Strapi
    // reserves the plain "status" attribute name when draftAndPublish is
    // enabled, since it collides with the Document Service's own
    // ?status=draft|published query parameter).
    status: entry.celebrationStatus || 'active',
    expiresAt: entry.expiresAt,
    publiclyAvailable: !entry.erasureRequestedAt && Boolean(entry.publishedAt || entry.hasPublishedVersion),
    retentionExpiresAt: entry.retentionExpiresAt || null,
    erasurePending: Boolean(entry.erasureRequestedAt),
    ...(entry.journeyType === 'story' ? {} : presentSchedule(entry)),
    premiumUnlocked: Boolean(entry.premiumUnlocked),
    journeyType: entry.journeyType || 'standard',
    ...(entry.journeyType === 'story' && {
      storyPresentation: entry.storyPresentation || 'birthday-story',
      groupInviteToken: entry.groupInviteToken || null,
      groupContributionsLocked: Boolean(entry.groupContributionsLocked),
      groupContributionCount: Number(entry.groupContributionCount || 0),
    }),
    storyState: entry.journeyType === 'story' ? (entry.storyExpiredAt || (entry.storyFirstPublishedAt && Date.parse(entry.expiresAt) <= Date.now()) ? 'expired' : entry.storyFirstPublishedAt ? 'active' : 'draft') : null,
    hasUnpublishedChanges: entry.storyRevision !== entry.storyPublishedRevision,
    firstOpenedAt: typeof engagement.firstOpenedAt === 'string' ? engagement.firstOpenedAt : null,
    openCount: Number.isInteger(engagement.openCount) && engagement.openCount > 0 ? engagement.openCount : 0,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    images: Array.isArray(entry.images) ? entry.images : [],
    owner: entry.owner
      ? {
          id: entry.owner.id,
          username: entry.owner.username,
          displayName: entry.owner.displayName || null,
          email: entry.owner.email,
        }
      : null,
  };
}

async function setCelebrationStatus(strapi, documentId, celebrationStatus) {
  return withCelebrationLock(strapi, documentId, async () => {
  // Strapi keeps a separate draft row alongside the published one for every
  // document (even ones created directly as published) — the Strapi admin
  // panel's Content Manager shows the DRAFT row by default. Updating only
  // the published row (as this used to do) left the draft stuck on its
  // original value forever, so admins would always see "Active" there no
  // matter how many times a celebration was paused/resumed. Updating by
  // documentId alone (no publishedAt filter) keeps both rows in sync.
  const updated = await strapi.db.query(UID).updateMany({
    where: { documentId },
    data: { celebrationStatus },
  });
  if (!updated?.count) return null;

  return strapi.db.query(UID).findOne({
    where: { documentId, publishedAt: { $notNull: true } },
    populate: DASHBOARD_POPULATE,
  });
  });
}

module.exports = createCoreController(UID, ({ strapi }) => ({
  async find(ctx) {
    if (!isServerToken(ctx)) {
      ctx.query.filters = { $and: [ctx.query.filters || {}, { $or: [{ journeyType: { $ne: 'story' } }, { journeyType: null }] }] };
    }
    return super.find(ctx);
  },
  async findOne(ctx) {
    if (!isServerToken(ctx)) {
      const story = await strapi.db.query(UID).findOne({ where: { documentId: ctx.params.id, journeyType: 'story' } });
      if (story) return ctx.notFound('Celebration not found');
    }
    return super.findOne(ctx);
  },
  async create(ctx) {
    if (blockCreation(ctx)) return;
    const data = ctx.request.body?.data || {};
    if (!isServerToken(ctx) && Object.keys(data).some(key => key.startsWith('standardEdit') || key === 'standardRevision')) return ctx.forbidden('Use the celebration dashboard editor');
    if (!isServerToken(ctx) && ['erasureRequestedAt', 'retentionExpiresAt'].some(key => Object.hasOwn(data, key))) return ctx.forbidden('Retention fields are managed by the server');
    if (!isServerToken(ctx) && Object.keys(data).some((key) => key.startsWith('story') || key === 'journeyType')) return ctx.forbidden('Use the Birthday Story creator');
    if (typeof data.customroute === 'string') {
      const normalizedRoute = data.customroute.trim().toLowerCase();
      data.customroute = normalizedRoute;
      if (RESERVED.has(normalizedRoute)) {
        return ctx.badRequest('This link name is reserved. Please choose another.');
      }
      if (normalizedRoute.length >= 3) {
        const existing = await strapi.db.query(UID).findOne({
          where: { customroute: { $eqi: normalizedRoute } },
          select: ['id'],
        });
        if (existing) {
          return ctx.conflict('Custom route is already taken');
        }
      }
    }
    const triggerError = applyTriggerTime(data);
    if (triggerError) return ctx.badRequest(triggerError);
    try {
      return await super.create(ctx);
    } catch (error) {
      const text = `${error?.message || ''} ${error?.details || ''}`;
      if (/unique|duplicate key|already exists|already taken/i.test(text)) {
        return ctx.conflict('Custom route is already taken');
      }
      throw error;
    }
  },
  async update(ctx) {
    if (!isServerToken(ctx)) return ctx.forbidden('Use the celebration dashboard editor');
    const pending = await strapi.db.query(UID).findOne({ where: { documentId: ctx.params.id, erasureRequestedAt: { $notNull: true } } });
    if (pending) return ctx.conflict('Deletion is in progress');
    const data = ctx.request.body?.data || {};
    if (Object.hasOwn(data, 'storyPresentation')) return ctx.forbidden('The Story presentation cannot be changed');
    if (!isServerToken(ctx) && ['erasureRequestedAt', 'retentionExpiresAt'].some(key => Object.hasOwn(data, key))) return ctx.forbidden('Retention fields are managed by the server');
    if (!isServerToken(ctx)) {
      const story = await strapi.db.query(UID).findOne({ where: { documentId: ctx.params.id, journeyType: 'story' } });
      if (story || Object.keys(data).some((key) => key.startsWith('story') || key === 'journeyType')) return ctx.forbidden('Use the Birthday Story creator');
    }
    if (data.triggerAt !== undefined || data.timezone !== undefined || data.triggerLocal !== undefined || data.expiresAt !== undefined) {
      return ctx.badRequest('The trigger time is set in the form and cannot be changed after publishing');
    }
    return super.update(ctx);
  },
  async delete(ctx) {
    if (!isServerToken(ctx)) return ctx.forbidden('Use the celebration dashboard');
    return super.delete(ctx);
  },
  async erase(ctx) {
    try {
      const { ownerId, country } = ctx.request.body || {};
      const result = await eraseOwnedCelebration(strapi, ctx.params.documentId, ownerId, country);
      if (!result) return ctx.notFound('Celebration not found');
      ctx.status = result.pending ? 202 : 200;
      ctx.body = result;
    } catch (error) {
      ctx.status = error.status || 503;
      ctx.body = { error: { message: error.status ? error.message : 'Could not finish permanent deletion. Please retry.' } };
    }
  },
  async mine(ctx) {
    const userId = ctx.state.user?.id;
    if (!userId) return ctx.unauthorized('Login required');

    const { page, pageSize } = parsePagination(ctx.query);
    const where = { owner: userId, ...visibleDashboardRows };
    ctx.body = await findDashboardPage(strapi, where, { page, pageSize });
  },

  async all(ctx) {
    const { page, pageSize, search } = parsePagination(ctx.query);
    const where = {
      ...visibleDashboardRows,
      ...(search ? { customroute: { $containsi: search } } : {}),
    };
    ctx.body = await findDashboardPage(strapi, where, { page, pageSize });
  },

  async pause(ctx) {
    const entry = await setCelebrationStatus(strapi, ctx.params.documentId, 'paused');
    if (!entry) return ctx.notFound('Celebration not found');
    ctx.body = { data: serializeForDashboard(entry) };
  },

  async resume(ctx) {
    const entry = await setCelebrationStatus(strapi, ctx.params.documentId, 'active');
    if (!entry) return ctx.notFound('Celebration not found');
    ctx.body = { data: serializeForDashboard(entry) };
  },

  async deleteCelebration(ctx) {
    const { documentId } = ctx.params;
    const existing = await strapi.db.query(UID).findOne({
      where: { documentId, publishedAt: { $notNull: true } },
      select: ['documentId', 'customroute'],
    });
    if (!existing) return ctx.notFound('Celebration not found');

    await strapi.service(UID).unpublishCelebration(documentId);
    ctx.body = {
      data: { documentId, customroute: existing.customroute, unpublished: true },
    };
  },
}));
