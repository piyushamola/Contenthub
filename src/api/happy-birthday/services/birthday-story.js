'use strict';
const { isDeepStrictEqual } = require('node:util');

const {
  FIREFLY_GARDEN,
  storyPresentation,
  storyOccasion,
  storyFeatures,
  normalizeStory,
  materializeStory,
  storyExpired,
  isInternalStoryDraftLink,
  isInternalStoryDraftRoute,
} = require('../utils/birthday-story');
const { celebrationExpiresAt, celebrationWindowEndMs } = require('../utils/celebration-expiry');
const {
  presentSchedule,
  storyTriggerExpiry,
  storyTriggerPatch,
  formatLocal,
  timezoneForCountry,
} = require('../utils/celebration-schedule');
const UID = 'api::happy-birthday.happy-birthday';
const PURCHASE = 'api::celebration-purchase.celebration-purchase';
const populate = { owner: true, storyAssets: true };
const { storyEditorStep } = require('../utils/story-editor-step');

function standardMessages(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch { value = [value]; }
    if (typeof value === 'string') value = [value];
  }
  return (Array.isArray(value) ? value : []).filter((message) =>
    typeof message === 'string' && !message.trim().toLowerCase().startsWith('__wishhappybday_experience:'));
}

module.exports = ({ strapi }) => ({
  async fromStandard(slug, ownerId, { country, browserTimeZone } = {}) {
    if (!Number.isInteger(ownerId) || typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{2,79}$/.test(slug))
      throw new Error('Standard celebration not found');
    const entry = await strapi.db.query(UID).findOne({
      where: {
        customroute: slug, owner: ownerId, publishedAt: { $notNull: true }, erasureRequestedAt: null,
        $or: [
          { journeyType: 'standard' },
          { journeyType: null },
          { journeyType: 'story', storyPresentation: FIREFLY_GARDEN, premiumUnlocked: true, storyFirstPublishedAt: { $notNull: true } },
        ],
      },
      populate: { images: true },
    });
    if (!entry || !Number.isFinite(celebrationWindowEndMs(entry)) || celebrationWindowEndMs(entry) <= Date.now())
      throw new Error('Standard celebration not found');
    const firefly = entry.storyPresentation === FIREFLY_GARDEN;
    if (firefly && (storyExpired(entry) || !entry.storyPublishedContent))
      throw new Error('Standard celebration not found');
    const messages = standardMessages(entry.birthdaymessages);
    const headline = firefly
      ? entry.storyPublishedContent.greeting || entry.storyPublishedContent.intro || messages[0] || ''
      : messages.length > 3 ? messages.shift() : messages[0] || '';
    const photos = firefly
      ? entry.storyPublishedContent.memories.flatMap(({ photo, caption }) => photo?.url ? [{ url: photo.url, name: photo.name, caption }] : [])
      : (entry.images || []).slice(0, 3).map((asset, index) => ({ url: asset.url, name: asset.name, caption: messages[index] || '' }));
    // This is a read. The original link, assets, payments and expiry are untouched.
    return {
      slug: entry.customroute,
      forName: entry.personname || '', hostName: entry.hostname || '',
      ...(firefly && { storyPresentation: FIREFLY_GARDEN }),
      headline, musicId: entry.musicId || '',
      triggerLocal: Date.parse(entry.triggerAt || '') > Date.now() + 120_000
        ? formatLocal(entry.triggerAt, timezoneForCountry(country, browserTimeZone)) : '',
      photos,
      captions: firefly ? photos.map(photo => photo.caption) : messages.slice(0, 3),
    };
  },
  async draft(documentId) {
    return strapi.db
      .query(UID)
      .findOne({
        where: { documentId, journeyType: 'story', publishedAt: null },
        populate,
      });
  },
  async owned(documentId, ownerId) {
    const entry = await this.draft(documentId);
    if (!entry || entry.erasureRequestedAt || !Number.isInteger(ownerId) || entry.owner?.id !== ownerId)
      throw new Error('Story not found');
    return entry;
  },
  async findBySlug(slug) {
    return strapi.db
      .query(UID)
      .findOne({
        where: {
          customroute: String(slug).toLowerCase(),
          journeyType: 'story',
          publishedAt: null,
        },
        populate,
      });
  },
  async addWish(slug, input) {
    return strapi.service('api::happy-birthday.celebration-wish')
      .addWish(slug, input, { storyOnly: true });
  },
  async read(documentId, ownerId, isAdmin = false) {
    const entry = isAdmin
      ? await this.draft(documentId)
      : await this.owned(documentId, ownerId);
    if (!entry) throw new Error('Story not found');
    const generatedDraftLink = isInternalStoryDraftLink(entry);
    const linkLocked = Boolean(entry.storyFirstPublishedAt) || (!generatedDraftLink && await strapi.db.query(PURCHASE).count({
      where: { celebrationDocumentId: documentId, productType: 'story' },
    }) > 0);
    return {
      documentId,
      storyPresentation: storyPresentation(entry.storyPresentation ?? undefined),
      ...(entry.occasion && { occasion: entry.occasion }),
      content: generatedDraftLink
        ? { ...entry.storyContent, slug: '' }
        : entry.storyContent,
      revision: entry.storyRevision,
      editorStep: storyEditorStep(entry.storyEditorStep ?? undefined),
      linkLocked,
      assets: (entry.storyAssets || []).map((a) => ({
        id: a.id,
        url: a.url,
        name: a.name,
        mime: a.mime,
        duration: entry.storyAssetMetadata?.[a.id]?.duration,
      })),
      state: storyExpired(entry)
        ? 'expired'
        : entry.storyFirstPublishedAt
          ? 'active'
          : 'draft',
      expiresAt: entry.expiresAt,
      ...presentSchedule(entry),
      triggerLocked: Boolean(entry.storyFirstPublishedAt),
      hasUnpublishedChanges:
        entry.storyRevision !== entry.storyPublishedRevision,
      slug: entry.customroute,
    };
  },
  async create(ownerId, country, creationId, requestedPresentation, requestedOccasion) {
    const presentation = storyPresentation(requestedPresentation);
    const occasion = storyOccasion(requestedOccasion, presentation);
    const user = await strapi.db
      .query('plugin::users-permissions.user')
      .findOne({ where: { id: ownerId } });
    if (!user) throw new Error('Log in to create a story');
    if (!/^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(creationId || ''))
      throw new Error('Invalid draft request');
    const slug = `story-${creationId}`;
    const previous = await this.findBySlug(slug);
    if (previous) {
      const current = await this.read(previous.documentId, ownerId);
      if (current.storyPresentation !== presentation)
        throw new Error('This draft uses a different presentation');
      if (storyOccasion(current.occasion, presentation) !== occasion)
        throw new Error('This draft uses a different occasion');
      return current;
    }
    const content = {
      version: 1,
      forName: '',
      hostName: user.displayName || user.username || '',
      // The required database route identifies this private draft. Only the
      // creator can choose the link that will eventually be published.
      slug: '',
      musicId: presentation === FIREFLY_GARDEN ? 'classic-celebration' : '',
      intro: '',
      greeting: '',
      cakeMessage: '',
      letter: '',
      reasons: ['', '', ''],
      memories: Array.from({ length: 3 }, () => ({
        photoId: null,
        caption: '',
        date: '',
      })),
      voiceId: null,
      scratchMessage: '',
      quizEnabled: false,
      quiz: Array.from({ length: 2 }, () => ({
        question: '',
        choices: ['', ''],
        correctIndex: 0,
      })),
    };
    const entry = await strapi.documents(UID).create({
      status: 'draft',
      data: {
        journeyType: 'story',
        storyPresentation: presentation,
        ...(requestedOccasion !== undefined && { occasion }),
        customroute: slug,
        owner: ownerId,
        country,
        hostemail: user.email,
        personemail: user.email,
        hostname: content.hostName,
        templateId: 'birthday-story',
        musicId: content.musicId || 'none',
        birthdaymessages: [],
        storyContent: content,
        storyRevision: 0,
        storyAssetMetadata: {},
      },
    });
    return this.read(entry.documentId, ownerId);
  },
  async save(documentId, ownerId, input, revision, trigger = {}) {
    let paidRecovery = null;
    await strapi.db.transaction(async () => {
      const entry = await this.owned(documentId, ownerId);
      if (storyExpired(entry))
        throw new Error(
          'This story has expired and cannot be changed or republished',
        );
      const presentation = storyPresentation(entry.storyPresentation ?? undefined);
      const occasion = storyOccasion(entry.occasion ?? undefined, presentation);
      for (const requested of [trigger.storyPresentation, input?.storyPresentation]) {
        if (requested !== undefined && storyPresentation(requested) !== presentation)
          throw new Error('The Story presentation cannot be changed');
      }
      for (const requested of [trigger.occasion, input?.occasion]) {
        if (requested !== undefined && storyOccasion(requested, presentation) !== occasion)
          throw new Error('The celebration occasion cannot be changed');
      }
      const content = normalizeStory(input, {
        presentation,
        occasion,
        assets: entry.storyAssets || [],
        metadata: entry.storyAssetMetadata || {},
      });
      if (isInternalStoryDraftRoute(content.slug) &&
        !(entry.storyFirstPublishedAt && content.slug === entry.customroute))
        throw new Error('This link name is reserved for private drafts');
      const purchases = await strapi.db.query(PURCHASE).findMany({
        where: { celebrationDocumentId: documentId, productType: 'story' },
      });
      const repairingInternalRoute = isInternalStoryDraftLink(entry);
      if (content.slug !== entry.customroute) {
        if (entry.storyFirstPublishedAt || (purchases.length && !repairingInternalRoute))
          throw new Error('The link name cannot change after checkout starts');
        if (content.slug) {
          const used = await strapi.db.query(UID).findOne({
            where: {
              customroute: { $eqi: content.slug },
              documentId: { $ne: documentId },
            },
          });
          if (used) throw new Error('That link name is already taken');
        }
      }
      const triggerPatch = storyTriggerPatch(entry, trigger);
      const editorStep = storyEditorStep(trigger.editorStep, entry.storyEditorStep || 0);
      const triggerChanged = Object.entries(triggerPatch).some(([key, value]) => key === 'triggerAt'
        ? (value ? Date.parse(value) : null) !== (entry[key] ? Date.parse(entry[key]) : null)
        : (value ?? null) !== (entry[key] ?? null));
      // Merely visiting another chapter must not create unpublished content edits.
      const stepOnly = trigger.editorStep !== undefined && !triggerChanged && isDeepStrictEqual(content, entry.storyContent);
      const result = await strapi.db.query(UID).updateMany({
        where: { id: entry.id, storyRevision: revision, erasureRequestedAt: null },
        data: {
          storyContent: content,
          storyRevision: stepOnly ? revision : revision + 1,
          storyEditorStep: editorStep,
          customroute: content.slug || entry.customroute,
          personname: content.forName,
          hostname: content.hostName,
          ...triggerPatch,
        },
      });
      if (!result.count)
        throw new Error(
          'This story changed in another tab. Reload before editing again',
        );
      if (repairingInternalRoute && content.slug) {
        // A pre-fix checkout may already point at the draft's generated route.
        // Keep its order, price, and captured content, changing only the link.
        for (const purchase of purchases) {
          if (purchase.celebrationSlug !== entry.customroute) continue;
          if (purchase.storySnapshot?.slug !== entry.customroute)
            throw new Error('This checkout needs manual link recovery');
          const updated = await strapi.db.query(PURCHASE).updateMany({
            where: {
              id: purchase.id,
              status: purchase.status,
              celebrationSlug: entry.customroute,
            },
            data: {
              celebrationSlug: content.slug,
              storySnapshot: { ...purchase.storySnapshot, slug: content.slug },
            },
          });
          if (!updated.count)
            throw new Error('Checkout changed while saving. Reload and try again');
          if (purchase.status === 'paid' && purchase.razorpayPaymentId)
            paidRecovery = { purchaseId: purchase.purchaseId, paymentId: purchase.razorpayPaymentId };
        }
      }
    });
    if (paidRecovery) {
      const purchase = await strapi.db.query(PURCHASE).findOne({
        where: { purchaseId: paidRecovery.purchaseId },
      });
      await this.publishCaptured(purchase, { id: paidRecovery.paymentId });
    }
    return this.read(documentId, ownerId);
  },
  async attach(documentId, ownerId, fileId, duration, kind) {
    await strapi.db.transaction(async () => {
      const owned = await this.owned(documentId, ownerId);
      // Serialize attachments to this draft before merging per-file metadata.
      const locked = await strapi.db.query(UID).updateMany({
        where: { id: owned.id },
        data: { updatedAt: new Date() },
      });
      if (!locked.count) throw new Error('Story not found');
      const entry = await this.owned(documentId, ownerId);
      if (storyExpired(entry)) throw new Error('This story has expired');
      const asset = await strapi.db
        .query('plugin::upload.file')
        .findOne({ where: { id: fileId } });
      if (!asset || !/^(image|audio|video)\//.test(asset.mime))
        throw new Error('Unsupported story upload');
      const dance = kind === 'dance-track';
      const firefly = entry.storyPresentation === FIREFLY_GARDEN;
      if ((kind !== undefined && !dance) || (dance && (!firefly || asset.mime !== 'audio/mpeg')))
        throw new Error('Choose a supported dance track for Firefly Garden');
      if (firefly && !dance && !asset.mime.startsWith('image/'))
        throw new Error('Firefly Garden supports photos and dance music');
      if (dance && !(typeof duration === 'number' && duration > 0 && duration <= 120))
        throw new Error('Dance music must be two minutes or shorter');
      if (!dance && asset.mime.startsWith('audio/') && !(duration > 0 && duration <= 30))
        throw new Error('Voice message must be 30 seconds or shorter');
      if (asset.mime.startsWith('video/') && !(duration > 0 && duration <= 10))
        throw new Error('Video message must be 10 seconds or shorter');
      if ((entry.storyAssets || []).length >= 30)
        throw new Error('This story has reached its upload limit');
      await strapi.documents(UID).update({
        documentId,
        status: 'draft',
        data: {
          storyAssets: { connect: [fileId] },
          storyAssetMetadata: {
            ...(entry.storyAssetMetadata || {}),
            [fileId]: { duration: duration || null, ...(dance ? { kind } : {}) },
          },
        },
      });
    });
    return this.read(documentId, ownerId);
  },
  async snapshot(entry) {
    if (isInternalStoryDraftLink(entry))
      throw new Error('Add link name');
    const presentation = storyPresentation(entry.storyPresentation ?? undefined);
    const occasion = storyOccasion(entry.occasion ?? undefined, presentation);
    const content = normalizeStory(entry.storyContent, {
      complete: true,
      presentation,
      occasion,
      assets: entry.storyAssets || [],
      metadata: entry.storyAssetMetadata || {},
    });
    const snapshot = materializeStory(
      content,
      entry.storyAssets || [],
      entry.storyAssetMetadata || {},
    );
    return {
      ...snapshot,
      ...(presentation === FIREFLY_GARDEN && { storyPresentation: presentation }),
      ...(entry.occasion && { occasion }),
    };
  },
  publicationFields(snapshot) {
    return {
      personname: snapshot.forName,
      hostname: snapshot.hostName,
      birthdaymessages: snapshot.memories.map((m) => m.caption),
      musicId: snapshot.musicId || 'none',
      templateId: 'birthday-story',
      storyPresentation: storyPresentation(snapshot.storyPresentation),
      images: snapshot.memories.map((m) => m.photoId),
      storyPublishedContent: snapshot,
    };
  },
  async updatePublished(documentId, ownerId, revision, requestedPresentation, requestedOccasion) {
    return strapi.db.transaction(async () => {
      const entry = await this.owned(documentId, ownerId);
      const presentation = storyPresentation(entry.storyPresentation ?? undefined);
      if (requestedPresentation !== undefined && storyPresentation(requestedPresentation) !== presentation)
        throw new Error('The Story presentation cannot be changed');
      if (requestedOccasion !== undefined && storyOccasion(requestedOccasion, presentation) !== storyOccasion(entry.occasion ?? undefined, presentation))
        throw new Error('The celebration occasion cannot be changed');
      if (
        !entry.storyFirstPublishedAt ||
        storyExpired(entry) ||
        !entry.premiumUnlocked
      )
        throw new Error('This story cannot be updated');
      const lock = await strapi.db
        .query(UID)
        .updateMany({
          where: { id: entry.id, storyRevision: revision },
          data: { storyPublishedRevision: revision },
        });
      if (!lock.count)
        throw new Error('Save the latest changes before publishing');
      const snapshot = await this.snapshot(entry);
      await strapi
        .documents(UID)
        .update({
          documentId,
          status: 'draft',
          data: {
            ...this.publicationFields(snapshot),
            storyPublishedRevision: revision,
          },
        });
      await strapi.documents(UID).publish({ documentId });
      return this.read(documentId, ownerId);
    });
  },
  async publishCaptured(purchase, payment) {
    return strapi.db.transaction(async () => {
      // Callers may hold an order row read before a creator repaired an old
      // generated link. The canonical row is the publication source.
      purchase = await strapi.db.query(PURCHASE).findOne({
        where: { purchaseId: purchase.purchaseId },
      });
      if (!purchase) throw new Error('Story payment record is unavailable');
      const entry = await this.draft(purchase.celebrationDocumentId);
      if (!entry || entry.erasureRequestedAt || storyExpired(entry))
        return {
          unlocked: false,
          expired: true,
          celebrationSlug: purchase.celebrationSlug,
        };
      const alreadyPublished = await strapi.db.query(UID).findOne({
        where: {
          documentId: entry.documentId,
          publishedAt: { $notNull: true },
        },
      });
      if (!alreadyPublished && (
        isInternalStoryDraftRoute(entry.customroute) ||
        purchase.celebrationSlug !== entry.customroute ||
        purchase.storySnapshot?.slug !== entry.customroute
      )) throw new Error('Add link name before publishing this paid story');
      // Claim the first publication once. Replayed webhooks never move the expiry.
      const firstPublishedAt = new Date().toISOString();
      const expiresAt = entry.triggerAt
        ? storyTriggerExpiry(entry, firstPublishedAt)
        : celebrationExpiresAt({ createdAt: firstPublishedAt, journeyType: 'story', premiumUnlocked: true });
      if (entry.triggerAt && !expiresAt) {
        return {
          unlocked: false,
          expired: true,
          celebrationSlug: purchase.celebrationSlug,
        };
      }
      await strapi.db.query(UID).updateMany({
        where: { id: entry.id, storyFirstPublishedAt: null },
        data: {
          storyFirstPublishedAt: firstPublishedAt,
          retentionExpiresAt: null,
          expiresAt,
          premiumUnlocked: true,
          premiumPaymentId: payment.id,
          premiumPurchaseId: purchase.purchaseId,
          premiumPurchasedAt: firstPublishedAt,
        },
      });
      const current = await this.draft(entry.documentId);
      const duplicatePayment = current.premiumPaymentId !== payment.id;
      if (!current.premiumUnlocked)
        return {
          unlocked: false,
          expired: true,
          celebrationSlug: purchase.celebrationSlug,
        };
      if (!alreadyPublished) {
        const canonical = duplicatePayment
          ? await strapi.db
              .query(PURCHASE)
              .findOne({ where: { purchaseId: current.premiumPurchaseId } })
          : purchase;
        if (!canonical?.storySnapshot)
          throw new Error('Story payment snapshot is unavailable');
        const presentation = storyPresentation(current.storyPresentation ?? undefined);
        if (storyPresentation(canonical.storySnapshot.storyPresentation) !== presentation)
          throw new Error('The paid Story uses a different presentation');
        if (storyOccasion(canonical.storySnapshot.occasion, presentation) !== storyOccasion(current.occasion ?? undefined, presentation))
          throw new Error('The paid Story uses a different occasion');
        await strapi.documents(UID).update({
          documentId: entry.documentId,
          status: 'draft',
          data: {
            ...this.publicationFields(canonical.storySnapshot),
            storyPublishedRevision: canonical.storyRevision,
          },
        });
        await strapi.documents(UID).publish({ documentId: entry.documentId });
      }
      return {
        unlocked: true,
        duplicatePayment,
        celebrationSlug: purchase.celebrationSlug,
        expiresAt: current.expiresAt,
        features: storyFeatures(current.storyPresentation),
        amountPaise: purchase.amountPaise,
        currency: purchase.currency,
      };
    });
  },
});
