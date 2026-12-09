'use strict';

const { createCoreController } = require('@strapi/strapi').factories;
const { BIRTHDAY_STORY, FIREFLY_GARDEN } = require('../../happy-birthday/utils/birthday-story');

const UID = 'api::celebration-purchase.celebration-purchase';

function message(error) {
  const cause = error?.cause;
  const detail = [cause?.code, cause?.message].filter(Boolean).join(': ');
  const base = String(error?.message || error || 'Payment request failed');
  return (detail ? `${base}: ${detail}` : base).slice(0, 1000);
}

module.exports = createCoreController(UID, ({ strapi }) => ({
  async pricing(ctx) {
    const pricing = strapi.service('api::currency-pricing.currency-pricing');
    const presentation = ctx.query.presentation;
    if (presentation !== undefined &&
      (ctx.query.product !== 'story' || ![BIRTHDAY_STORY, FIREFLY_GARDEN].includes(presentation)))
      return ctx.badRequest('Choose a supported Story presentation');
    if (presentation === FIREFLY_GARDEN) {
      const prices = await pricing.fireflySettings();
      if (!prices) ctx.throw(503, 'Firefly Garden pricing is unavailable');
      ctx.body = prices;
      return;
    }
    ctx.body = ctx.query.product === 'story' ? await pricing.storySettings() : await pricing.currentPrices();
  },

  async access(ctx) {
    const slug = String(ctx.params.slug || '');
    // A missing or nonsensical route is a normal page view, not a service failure.
    if (!/^[a-z0-9][a-z0-9-]{2,79}$/i.test(slug)) {
      ctx.body = { found: false, unlocked: false, features: [], journeyType: 'standard', expiresAt: null, amountPaise: 0, currency: 'INR', ownerId: null };
      return;
    }
    // This token-scoped endpoint receives the visitor country from the trusted
    // Next server. It only fills a missing/invalid saved billing country.
    const country = typeof ctx.query.country === 'string' && /^[A-Z]{2}$/i.test(ctx.query.country.trim())
      ? ctx.query.country.trim().toUpperCase() : undefined;
    const result = await strapi.service(UID).getAccess(slug, country);
    if (!result) {
      ctx.body = { found: false, unlocked: false, features: [], journeyType: 'standard', expiresAt: null, amountPaise: 0, currency: 'INR', ownerId: null };
      return;
    }
    ctx.body = { found: true, ...result };
  },

  async createOrder(ctx) {
    try {
      // Note: this route is authenticated with a server-only API token, so
      // ctx.state.user is not populated here. When the creator is logged in,
      // the trusted Next.js server includes `ownerId` in the request body
      // (derived from its own verified session) and the service persists it.
      ctx.body = await strapi.service(UID).createOrder(ctx.request.body || {});
    } catch (error) {
      if (error.code === 'STANDARD_PREMIUM_RETIRED') ctx.throw(410, error.message);
      if (error.code === 'FIREFLY_PRICE_UNAVAILABLE') ctx.throw(503, error.message);
      strapi.log.error(`Create celebration order failed: ${message(error)}`);
      return ctx.badRequest(message(error));
    }
  },

  async verify(ctx) {
    try {
      ctx.body = await strapi.service(UID).verifyPayment(ctx.request.body || {});
    } catch (error) {
      strapi.log.error(`Verify celebration payment failed: ${message(error)}`);
      return ctx.badRequest(message(error));
    }
  },

  async status(ctx) {
    const result = await strapi.service(UID).getStatus(ctx.params.purchaseId);
    if (!result) return ctx.notFound('Purchase not found');
    ctx.body = result;
  },

  async webhook(ctx) {
    try {
      ctx.body = await strapi.service(UID).processWebhook(ctx.request.body || {});
    } catch (error) {
      strapi.log.error(`Process Razorpay webhook failed: ${message(error)}`);
      return ctx.internalServerError('Webhook could not be processed');
    }
  },
}));
