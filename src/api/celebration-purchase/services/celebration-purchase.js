'use strict';

const crypto = require('crypto');
const { createCoreService } = require('@strapi/strapi').factories;

const PURCHASE_UID = 'api::celebration-purchase.celebration-purchase';
const WEBHOOK_UID = 'api::payment-webhook-event.payment-webhook-event';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';
const PRICING_UID = 'api::currency-pricing.currency-pricing';
const { celebrationExpiresAt, paidCelebrationExpiresAt } = require('../../happy-birthday/utils/celebration-expiry');
const { assertStoryCheckoutSchedule } = require('../../happy-birthday/utils/celebration-schedule');
const { withCelebrationLock } = require('../../happy-birthday/utils/celebration-lock');
const { BIRTHDAY_STORY, FIREFLY_GARDEN, storyFeatures } = require('../../happy-birthday/utils/birthday-story');
// Internal only. A status poll and a webhook can observe the same transition.
// Aggregate by (orderKey, stage), never by the number of log lines.
function paymentStage(strapi, stage, purchase) {
  try {
    const orderKey = crypto.createHash("sha256").update(purchase.purchaseId).digest("hex").slice(0, 32);
    const product = purchase.productType !== "story" ? "standard"
      : purchase.storySnapshot?.storyPresentation === FIREFLY_GARDEN ? "firefly-garden" : "story";
    strapi.log?.info?.(JSON.stringify({
      event: "payment_lifecycle", at: new Date().toISOString(), stage, orderKey, product,
      amountMinor: purchase.amountPaise, currency: purchase.currency,
    }));
  } catch {
    // A logging outage must never change payment or publication outcomes.
  }
}

const DEMO_SLUGS = new Set(
  (process.env.BIRTHDAY_EXPIRY_EXCLUDED_ROUTES || 'elena,matt,mike')
    .split(',')
    .map((slug) => slug.trim().toLowerCase())
    .filter(Boolean),
);
const PURCHASE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STANDARD_OPENING_PAYWALL_START_MS = Date.parse('2026-12-13T12:15:00.000Z');

function safeMessage(error) {
  return String(error?.message || error || 'Unknown payment error').slice(0, 1000);
}

const EUROZONE_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK',
]);

function currencyForCountry(country) {
  const code = String(country || '').trim().toUpperCase();
  if (code === 'IN') return 'INR';
  if (code === 'PK') return 'PKR';
  if (code === 'PH') return 'PHP';
  if (code === 'ID') return 'IDR';
  if (code === 'MY') return 'MYR';
  if (code === 'SG') return 'SGD';
  if (code === 'GB') return 'GBP';
  if (EUROZONE_COUNTRIES.has(code)) return 'EUR';
  return 'USD';
}

function offerForCountry(country, prices) {
  const preferred = currencyForCountry(country);
  const currency =
    preferred !== 'INR' && preferred !== 'USD' &&
    (!Number.isSafeInteger(prices?.[preferred]) || prices[preferred] <= 0)
      ? 'USD'
      : preferred;
  return { amountPaise: prices[currency], currency };
}

function originalForQuote(prices, currency, amount) {
  const original = prices[`original${currency}`];
  return Number.isSafeInteger(amount) && amount > 0 &&
    Number.isSafeInteger(original) && original > amount ? original : null;
}

function billingCountry(celebration, fallbackCountry) {
  const savedCountry = String(celebration?.country || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(savedCountry) ? savedCountry : fallbackCountry;
}

function toIsoFromUnix(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString();
}

module.exports = createCoreService(PURCHASE_UID, ({ strapi }) => ({
  get credentials() {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      throw new Error('Razorpay is not configured');
    }
    return { keyId, keySecret };
  },

  async razorpay(path, init = {}) {
    const { keyId, keySecret } = this.credentials;
    const response = await fetch(`https://api.razorpay.com/v1${path}`, {
      ...init,
      signal: init.signal || AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error?.description || `Razorpay request failed (${response.status})`);
    }
    return data;
  },

  async findCelebration(slug) {
    const normalizedSlug = String(slug || '').trim().toLowerCase();
    if (!normalizedSlug) return null;
    const published = await strapi.db.query(CELEBRATION_UID).findOne({
      where: {
        customroute: { $eqi: normalizedSlug },
        publishedAt: { $notNull: true },
        erasureRequestedAt: null,
      },
      select: [
        'documentId',
        'customroute',
        'createdAt',
        'updatedAt',
        'expiresAt',
        'triggerAt',
        'celebrationStatus',
        'country',
        'premiumUnlocked',
        'premiumPurchasedAt',
        'premiumPurchaseId',
        'premiumPaymentId',
        'journeyType', 'storyPresentation', 'storyFirstPublishedAt', 'storyExpiredAt',
      ],
      populate: { owner: { select: ['id'] } },
    });
    if (published) return { ...published, storyIsPublished: true };
    const draft = await strapi.service('api::happy-birthday.birthday-story').findBySlug(normalizedSlug);
    return draft && !draft.erasureRequestedAt ? { ...draft, storyIsPublished: false } : null;
  },

  accessFor(celebration, prices, fallbackCountry) {
    const isStory = celebration.journeyType === 'story';
    const expiresAt = celebration.journeyType === 'story' ? celebration.expiresAt : celebrationExpiresAt(celebration);
    const expiryMs = Date.parse(expiresAt || '');
    const unlocked = Boolean(
      celebration?.premiumUnlocked &&
        (celebration.journeyType !== 'story' || (celebration.storyIsPublished && !celebration.storyExpiredAt)) &&
        Number.isFinite(expiryMs) &&
        expiryMs > Date.now(),
    );
    const createdMs = Date.parse(
      celebration.createdAt instanceof Date
        ? celebration.createdAt.toISOString()
        : String(celebration.createdAt || ''),
    );
    const grandfatheredStandardOpening =
      !isStory && Number.isFinite(createdMs) && createdMs < STANDARD_OPENING_PAYWALL_START_MS;
    const offer = offerForCountry(billingCountry(celebration, fallbackCountry), prices || { INR: 0, USD: 0 });
    return {
      contentVersion: celebration.updatedAt instanceof Date
        ? celebration.updatedAt.toISOString()
        : typeof celebration.updatedAt === 'string' ? celebration.updatedAt : null,
      unlocked,
      openingUnlocked: isStory ? unlocked : unlocked || grandfatheredStandardOpening,
      standardVideoAvailable: !isStory && celebration.storyIsPublished === true &&
        celebration.celebrationStatus !== 'paused' &&
        !(Date.parse(celebration.triggerAt || '') > Date.now()) && expiryMs > Date.now(),
      features: isStory ? (unlocked ? storyFeatures(celebration.storyPresentation) : []) : unlocked ? ['video', 'collage'] : ['collage'],
      journeyType: celebration.journeyType || 'standard',
      ...(isStory && { storyPresentation: celebration.storyPresentation || BIRTHDAY_STORY }),
      expiresAt,
      amountPaise: offer.amountPaise,
      currency: offer.currency,
      originalAmountPaise: originalForQuote(prices || {}, offer.currency, offer.amountPaise),
      // Lets the Next.js layer recognize a logged-in owner as the host from
      // any device, without a second round trip just to read this field.
      ownerId: celebration?.owner?.id ?? null,
    };
  },

  async pricesFor(celebration) {
    const pricing = strapi.service(PRICING_UID);
    if (celebration.journeyType !== 'story') return pricing.currentPrices();
    return celebration.storyPresentation === FIREFLY_GARDEN ? pricing.fireflySettings() : pricing.storySettings();
  },

  fallbackPricesFor(celebration) {
    if (celebration.journeyType !== 'story') {
      return { INR: 2700, USD: 200, GBP: 135, EUR: 200, PKR: 48000, PHP: 11000, IDR: 3200000, MYR: 720, SGD: 225 };
    }
    if (celebration.storyPresentation === FIREFLY_GARDEN) {
      return { INR: 9900, USD: 500, GBP: 210, EUR: 500, PKR: 75000, PHP: 17500, IDR: 5000000, MYR: 1120, SGD: 350 };
    }
    return { INR: 4900, USD: 300, GBP: 165, EUR: 300, PKR: 60000, PHP: 14000, IDR: 4000000, MYR: 900, SGD: 280 };
  },

  async getAccess(slug, fallbackCountry) {
    const celebration = await this.findCelebration(slug);
    if (!celebration) return null;
    const prices = (await this.pricesFor(celebration).catch(() => null)) || this.fallbackPricesFor(celebration);
    const access = this.accessFor(celebration, prices, fallbackCountry);
    if (celebration.journeyType === 'story' && !access.unlocked) {
      const pending = await strapi.db.query(PURCHASE_UID).findOne({ where: { celebrationDocumentId: celebration.documentId, productType: 'story', status: 'created' } });
      if (pending) return {
        ...access,
        amountPaise: pending.amountPaise,
        currency: pending.currency,
        originalAmountPaise: originalForQuote(prices || {}, pending.currency, pending.amountPaise),
      };
    }
    return access;
  },

  async createOrder({ slug, purchaseId, country, ownerId }) {
    const normalizedOwnerId = Number.isInteger(ownerId) ? ownerId : null;
    if (!PURCHASE_ID_PATTERN.test(String(purchaseId || ''))) {
      throw new Error('A valid purchase id is required');
    }
    const celebration = await this.findCelebration(slug);
    if (!celebration) throw new Error('Celebration not found');
    if (!normalizedOwnerId || celebration.owner?.id !== normalizedOwnerId) {
      throw new Error('Only the logged-in creator can upgrade this celebration');
    }
    if (DEMO_SLUGS.has(celebration.customroute.toLowerCase())) {
      throw new Error('Demo celebrations do not require payment');
    }
    const access = this.accessFor(celebration, null, country);
    if (celebration.storyExpiredAt || (celebration.journeyType !== 'story' && !access.expiresAt) || (access.expiresAt && Date.parse(access.expiresAt) <= Date.now())) {
      throw new Error('Celebration has expired');
    }
    if (access.unlocked) return { alreadyUnlocked: true, access: await this.getAccess(slug, country) };

    // Run before returning an existing provider order too. Draft saves retain
    // old schedules, but starting checkout must require an explicit correction.
    if (celebration.journeyType === 'story') assertStoryCheckoutSchedule(celebration);

    let existing = celebration.journeyType === 'story'
      ? await strapi.db.query(PURCHASE_UID).findOne({ where: { celebrationDocumentId: celebration.documentId, productType: 'story', status: { $in: ['creating', 'created', 'paid'] } }, orderBy: { createdAt: 'desc' } })
      : await strapi.db.query(PURCHASE_UID).findOne({ where: { purchaseId } });
    if (celebration.journeyType === 'story' && existing?.status === 'creating' && !existing.razorpayOrderId && Date.parse(existing.createdAt) < Date.now() - 120_000) {
      // No checkout was returned to a browser. Recover a worker that stopped
      // between claiming the attempt and recording the provider order.
      const released = await strapi.db.query(PURCHASE_UID).updateMany({ where: { id: existing.id, status: 'creating', razorpayOrderId: null }, data: { status: 'failed', storyOrderKey: null, failureReason: 'Checkout preparation interrupted' } });
      if (released.count) existing = null;
    }
    if (existing) {
      if (existing.celebrationDocumentId !== celebration.documentId) {
        throw new Error('Purchase id belongs to another celebration');
      }
      if (existing.status === 'paid') {
        const existingAccess = await this.getAccess(slug);
        if (existingAccess?.unlocked) {
          return { alreadyUnlocked: true, access: existingAccess };
        }
        throw new Error('This celebration has expired and the payment attempt cannot be reused');
      }
      if (existing.status === 'created' && existing.razorpayOrderId) {
        return {
          purchaseId: existing.purchaseId,
          orderId: existing.razorpayOrderId,
          keyId: this.credentials.keyId,
          amount: existing.amountPaise,
          currency: existing.currency,
        };
      }
      throw new Error(existing.productType === 'story' ? 'Checkout is already being prepared. Please try again in a moment' : 'This payment attempt cannot be reused');
    }

    const prices = (await this.pricesFor(celebration).catch(() => null)) || this.fallbackPricesFor(celebration);
    const offer = offerForCountry(billingCountry(celebration, country), prices);
    const receipt = `whb_${purchaseId.replace(/-/g, '').slice(0, 28)}`;

    if (celebration.journeyType !== 'story') {
      await strapi.db.query(PURCHASE_UID).create({
        data: {
          purchaseId,
          celebrationDocumentId: celebration.documentId,
          celebrationSlug: celebration.customroute,
          receipt,
          productType: 'premium',
          amountPaise: offer.amountPaise,
          currency: offer.currency,
          status: 'creating',
          owner: normalizedOwnerId,
        },
      });
      try {
        const order = await this.razorpay('/orders', {
          method: 'POST',
          body: JSON.stringify({
            amount: offer.amountPaise,
            currency: offer.currency,
            receipt,
            notes: {
              product: 'standard_video_v1',
              celebration_id: celebration.documentId,
            },
          }),
        });
        const savedOrder = await strapi.db.query(PURCHASE_UID).updateMany({
          where: { purchaseId, status: 'creating' },
          data: {
            razorpayOrderId: order.id,
            providerStatus: order.status,
            status: 'created',
          },
        });
        if (!savedOrder.count) throw new Error('This checkout was replaced. Please try again');
        paymentStage(strapi, "order_created", { purchaseId, ...offer, productType: "premium" });
        return {
          purchaseId,
          orderId: order.id,
          keyId: this.credentials.keyId,
          amount: offer.amountPaise,
          currency: offer.currency,
        };
      } catch (error) {
        await strapi.db.query(PURCHASE_UID).update({
          where: { purchaseId },
          data: { status: 'failed', failureReason: safeMessage(error) },
        });
        throw error;
      }
    }

    // Only new orders use the latest Strapi price. A Razorpay order that
    // already exists keeps the amount recorded when it was created.
    if (celebration.storyFirstPublishedAt) throw new Error('This story cannot be republished');
    const stories = strapi.service('api::happy-birthday.birthday-story');
    const storyDraft = await stories.owned(celebration.documentId, normalizedOwnerId);
    assertStoryCheckoutSchedule(storyDraft);
    const storySnapshot = await stories.snapshot(storyDraft);
    try { await strapi.db.query(PURCHASE_UID).create({
      data: {
        purchaseId,
        celebrationDocumentId: celebration.documentId,
        celebrationSlug: celebration.customroute,
        receipt,
        productType: 'story',
        // A database constraint also protects checkout across workers/tabs.
        storyOrderKey: celebration.documentId,
        storySnapshot, storyRevision: storyDraft.storyRevision ?? null,
        amountPaise: offer.amountPaise,
        currency: offer.currency,
        status: 'creating',
        owner: normalizedOwnerId,
      },
    }); } catch (error) {
      if (await strapi.db.query(PURCHASE_UID).findOne({ where: { storyOrderKey: celebration.documentId } })) throw new Error('Checkout is already being prepared. Please try again in a moment');
      throw error;
    }

    try {
      const order = await this.razorpay('/orders', {
        method: 'POST',
        body: JSON.stringify({
          amount: offer.amountPaise,
          currency: offer.currency,
          receipt,
          notes: {
            product: celebration.storyPresentation === FIREFLY_GARDEN ? 'firefly_garden_v1' : 'birthday_story_v1',
            celebration_id: celebration.documentId,
          },
        }),
      });
      const savedOrder = await strapi.db.query(PURCHASE_UID).updateMany({
        where: { purchaseId, status: 'creating' },
        data: {
          razorpayOrderId: order.id,
          providerStatus: order.status,
          status: 'created',
        },
      });
      if (!savedOrder.count) throw new Error('This checkout was replaced. Please try again');
      paymentStage(strapi, "order_created", { purchaseId, ...offer, productType: "story", storySnapshot });
      return {
        purchaseId,
        orderId: order.id,
        keyId: this.credentials.keyId,
        amount: offer.amountPaise,
        currency: offer.currency,
      };
    } catch (error) {
      await strapi.db.query(PURCHASE_UID).update({
        where: { purchaseId },
        data: { status: 'failed', storyOrderKey: null, failureReason: safeMessage(error) },
      });
      throw error;
    }
  },

  async grantCapturedPurchase(purchase, payment) {
    if (purchase.productType === 'story') {
      const result = await strapi.service('api::happy-birthday.birthday-story').publishCaptured(purchase, payment);
      await strapi.db.query(PURCHASE_UID).update({ where: { purchaseId: purchase.purchaseId }, data: {
        razorpayPaymentId: payment.id, providerStatus: payment.status, status: 'paid', purchasedAt: toIsoFromUnix(payment.created_at),
        failureReason: result.duplicatePayment ? 'Duplicate captured payment; review for refund' : result.expired ? 'Story no longer available; review for refund' : null,
      } });
      return result;
    }
    return this.grantLegacyStandardPurchase(purchase, payment);
  },

  /** Legacy fulfillment for pre-retirement Standard Premium orders. */
  async grantLegacyStandardPurchase(purchase, payment) {
    return withCelebrationLock(strapi, purchase.celebrationDocumentId, async () => {
    const purchasedAt = toIsoFromUnix(payment.created_at);
    const celebrationBeforeGrant = await strapi.db.query(CELEBRATION_UID).findOne({
      where: { documentId: purchase.celebrationDocumentId },
      select: [
        'createdAt',
        'triggerAt',
        'expiresAt',
        'erasureRequestedAt',
        'premiumUnlocked',
        'premiumPaymentId',
      ],
    });
    if (!celebrationBeforeGrant || celebrationBeforeGrant.erasureRequestedAt) {
      await strapi.db.query(PURCHASE_UID).update({
        where: { purchaseId: purchase.purchaseId },
        data: {
          razorpayPaymentId: payment.id,
          providerStatus: payment.status,
          status: 'paid',
          purchasedAt,
          failureReason:
            'Payment captured after the celebration was deleted; review for refund',
        },
      });
      return {
        status: 'paid',
        unlocked: false,
        expired: true,
        celebrationSlug: purchase.celebrationSlug,
        features: [],
        expiresAt: null,
        amountPaise: purchase.amountPaise,
        currency: purchase.currency,
      };
    }
    const expiresAt = celebrationExpiresAt(celebrationBeforeGrant);
    const celebrationActive = Boolean(
      expiresAt && Date.parse(expiresAt) > Date.now(),
    );

    if (!celebrationActive) {
      await strapi.db.query(PURCHASE_UID).update({
        where: { purchaseId: purchase.purchaseId },
        data: {
          razorpayPaymentId: payment.id,
          providerStatus: payment.status,
          status: 'paid',
          purchasedAt,
          failureReason:
            'Payment captured after the celebration expired; review for refund',
        },
      });
      return {
        status: 'paid',
        unlocked: false,
        expired: true,
        celebrationSlug: purchase.celebrationSlug,
        features: [],
        expiresAt,
        amountPaise: purchase.amountPaise,
        currency: purchase.currency,
      };
    }

    const paidExpiresAt = paidCelebrationExpiresAt(celebrationBeforeGrant, purchasedAt) || expiresAt;
    const updateResult = await strapi.db.query(CELEBRATION_UID).updateMany({
      where: {
        documentId: purchase.celebrationDocumentId,
        premiumUnlocked: { $ne: true },
      },
      data: {
        premiumUnlocked: true,
        premiumPurchasedAt: purchasedAt,
        premiumPurchaseId: purchase.purchaseId,
        premiumPaymentId: payment.id,
        expiresAt: paidExpiresAt,
      },
    });

    let canonicalPaymentId = payment.id;
    let finalExpiresAt = paidExpiresAt;
    if (!updateResult?.count) {
      const celebration = await strapi.db.query(CELEBRATION_UID).findOne({
        where: { documentId: purchase.celebrationDocumentId },
        select: ['premiumUnlocked', 'premiumPaymentId', 'expiresAt'],
      });
      if (!celebration?.premiumUnlocked || !celebration?.premiumPaymentId) {
        throw new Error('Could not grant celebration access');
      }
      canonicalPaymentId = celebration.premiumPaymentId;
      if (celebration.expiresAt) finalExpiresAt = celebration.expiresAt;
    }

    await strapi.db.query(PURCHASE_UID).update({
      where: { purchaseId: purchase.purchaseId },
      data: {
        razorpayPaymentId: payment.id,
        providerStatus: payment.status,
        status: 'paid',
        purchasedAt,
        failureReason:
          canonicalPaymentId && canonicalPaymentId !== payment.id
            ? 'Duplicate captured payment; review for refund'
            : null,
      },
    });

    return {
      unlocked: true,
      celebrationSlug: purchase.celebrationSlug,
      features: ['video', 'collage'],
      expiresAt: finalExpiresAt,
      amountPaise: purchase.amountPaise,
      currency: purchase.currency,
      duplicatePayment: Boolean(
        canonicalPaymentId && canonicalPaymentId !== payment.id,
      ),
    };
    });
  },

  async reconcileCapturedPurchase(purchase, paymentId) {
    const payment = await this.razorpay(`/payments/${encodeURIComponent(paymentId)}`);
    if (payment.order_id !== purchase.razorpayOrderId) {
      throw new Error('Payment does not belong to this order');
    }
    await strapi.db.query(PURCHASE_UID).update({
      where: { purchaseId: purchase.purchaseId },
      data: {
        razorpayPaymentId: payment.id,
        providerStatus: payment.status,
      },
    });
    const order = await this.razorpay(
      `/orders/${encodeURIComponent(purchase.razorpayOrderId)}`,
    );
    if (
      payment.amount !== purchase.amountPaise ||
      payment.currency !== purchase.currency ||
      payment.status !== 'captured' ||
      order.amount !== purchase.amountPaise ||
      order.currency !== purchase.currency ||
      order.status !== 'paid'
    ) {
      paymentStage(strapi, payment.status === "failed" ? "attempt_failed" : "verification_pending", purchase);
      return { pending: true, status: payment.status };
    }
    paymentStage(strapi, "capture_verified", purchase);
    try {
      const result = await this.grantCapturedPurchase(purchase, payment);
      const stage = result.expired || result.duplicatePayment ? "refund_review"
        : !result.unlocked ? "fulfilment_pending"
        : purchase.productType === "story" ? "published" : "upgraded";
      paymentStage(strapi, stage, purchase);
      return result;
    } catch (error) {
      paymentStage(strapi, "fulfilment_failed", purchase);
      throw error;
    }
  },

  async verifyPayment({ purchaseId, orderId, paymentId, signature }) {
    const purchase = await strapi.db.query(PURCHASE_UID).findOne({
      where: { purchaseId },
    });
    if (!purchase || purchase.razorpayOrderId !== orderId) {
      throw new Error('Payment does not match this purchase');
    }
    const expected = crypto
      .createHmac('sha256', this.credentials.keySecret)
      .update(`${purchase.razorpayOrderId}|${paymentId}`)
      .digest('hex');
    const provided = Buffer.from(String(signature || ''), 'utf8');
    const expectedBuffer = Buffer.from(expected, 'utf8');
    if (
      provided.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(provided, expectedBuffer)
    ) {
      throw new Error('Payment signature is invalid');
    }
    return this.reconcileCapturedPurchase(purchase, paymentId);
  },

  async getStatus(purchaseId) {
    const purchase = await strapi.db.query(PURCHASE_UID).findOne({
      where: { purchaseId },
    });
    if (!purchase) return null;
    if (
      purchase.status === 'created' &&
      purchase.razorpayOrderId
    ) {
      return this.reconcileOrder(
        purchase.razorpayOrderId,
        purchase.razorpayPaymentId,
      );
    }
    const access = await this.getAccess(purchase.celebrationSlug);
    return {
      status: purchase.status,
      celebrationSlug: purchase.celebrationSlug,
      unlocked: Boolean(purchase.status === 'paid' && access?.unlocked),
      expired: Boolean(purchase.status === 'paid' && !access?.unlocked),
      expiresAt: access?.expiresAt || null,
      amountPaise: purchase.amountPaise,
      currency: purchase.currency,
    };
  },

  async reconcileOrder(orderId, preferredPaymentId) {
    const purchase = await strapi.db.query(PURCHASE_UID).findOne({
      where: { razorpayOrderId: orderId },
    });
    if (!purchase) return { ignored: true };
    let paymentId = preferredPaymentId;
    if (!paymentId) {
      const payments = await this.razorpay(
        `/orders/${encodeURIComponent(orderId)}/payments`,
      );
      paymentId = payments.items?.find((item) => item.status === 'captured')?.id;
    }
    if (!paymentId) return { pending: true };
    return this.reconcileCapturedPurchase(purchase, paymentId);
  },

  async revokeRefundedPayment(paymentId) {
    const purchase = await strapi.db.query(PURCHASE_UID).findOne({
      where: { razorpayPaymentId: paymentId },
    });
    if (!purchase) return { ignored: true };
    const payment = await this.razorpay(
      `/payments/${encodeURIComponent(paymentId)}`,
    );
    const refundedAmount = Number(payment.amount_refunded);
    if (!Number.isFinite(refundedAmount)) {
      throw new Error('Refund total is unavailable');
    }
    if (refundedAmount < purchase.amountPaise) {
      await strapi.db.query(PURCHASE_UID).update({
        where: { purchaseId: purchase.purchaseId },
        data: { providerStatus: 'partially_refunded' },
      });
      return { refunded: true, partial: true, entitlementRevoked: false };
    }
    return withCelebrationLock(strapi, purchase.celebrationDocumentId, async () => {
    await strapi.db.query(PURCHASE_UID).update({
      where: { purchaseId: purchase.purchaseId },
      data: { status: 'refunded', providerStatus: 'refunded' },
    });
    const celebration = await strapi.db.query(CELEBRATION_UID).findOne({
      where: {
        documentId: purchase.celebrationDocumentId,
        premiumPaymentId: paymentId,
      },
      select: ['documentId'],
    });
    if (!celebration) return { refunded: true, entitlementRevoked: false };
    await strapi.db.query(CELEBRATION_UID).updateMany({
      where: {
        documentId: purchase.celebrationDocumentId,
        premiumPaymentId: paymentId,
      },
      data: {
        premiumUnlocked: false,
      },
    });
    if (purchase.productType === 'story') {
      await strapi.db.query(CELEBRATION_UID).updateMany({ where: { documentId: purchase.celebrationDocumentId }, data: { storyExpiredAt: new Date().toISOString() } });
      await strapi.service(CELEBRATION_UID).unpublishCelebration(purchase.celebrationDocumentId);
    }
    return { refunded: true, entitlementRevoked: true };
    });
  },

  async processWebhook({ eventId, event }) {
    if (!eventId || !event?.event) throw new Error('Invalid webhook event');
    let inbox = await strapi.db.query(WEBHOOK_UID).findOne({
      where: { eventId },
    });
    if (inbox?.status === 'processed' || inbox?.status === 'ignored') {
      return { duplicate: true };
    }
    if (!inbox) {
      const payment = event.payload?.payment?.entity;
      const order = event.payload?.order?.entity;
      const refund = event.payload?.refund?.entity;
      inbox = await strapi.db.query(WEBHOOK_UID).create({
        data: {
          eventId,
          eventType: event.event,
          status: 'received',
          payload: {
            paymentId: payment?.id || null,
            orderId: order?.id || payment?.order_id || null,
            refundId: refund?.id || null,
            refundPaymentId: refund?.payment_id || null,
            paymentStatus: payment?.status || null,
            refundStatus: refund?.status || null,
          },
        },
      });
    }
    try {
      let result = { ignored: true };
      const payment = event.payload?.payment?.entity;
      const order = event.payload?.order?.entity;
      const refund = event.payload?.refund?.entity;
      if (event.event === 'payment.captured' && payment?.order_id) {
        result = await this.reconcileOrder(payment.order_id, payment.id);
      } else if (event.event === 'order.paid' && order?.id) {
        result = await this.reconcileOrder(order.id, payment?.id);
      } else if (event.event === 'refund.processed' && refund?.payment_id) {
        result = await this.revokeRefundedPayment(refund.payment_id);
      }
      await strapi.db.query(WEBHOOK_UID).update({
        where: { eventId },
        data: {
          status: result.pending
            ? 'received'
            : result.ignored
              ? 'ignored'
              : 'processed',
          processedAt: result.pending ? null : new Date().toISOString(),
          lastError: null,
        },
      });
      return result;
    } catch (error) {
      await strapi.db.query(WEBHOOK_UID).update({
        where: { eventId },
        data: { status: 'failed', lastError: safeMessage(error) },
      });
      throw error;
    }
  },

  /** Retry captured payments and webhook events missed by a request worker. */
  async reconcilePending() {
    const now = Date.now();
    const purchases = await strapi.db.query(PURCHASE_UID).findMany({
      where: {
        status: 'created',
        razorpayOrderId: { $notNull: true },
        createdAt: {
          $gte: new Date(now - 48 * 60 * 60 * 1000),
          $lte: new Date(now - 2 * 60 * 1000),
        },
      },
      orderBy: { createdAt: 'desc' },
      limit: 50,
    });
    const events = await strapi.db.query(WEBHOOK_UID).findMany({
      where: { status: { $in: ['received', 'failed'] } },
      orderBy: { createdAt: 'desc' },
      limit: 50,
    });
    const result = { purchasesChecked: 0, eventsChecked: 0, failed: 0 };

    for (const purchase of purchases) {
      try {
        await this.reconcileOrder(
          purchase.razorpayOrderId,
          purchase.razorpayPaymentId,
        );
        result.purchasesChecked += 1;
      } catch (error) {
        result.failed += 1;
        strapi.log.error(
          `Payment recovery failed for ${purchase.purchaseId}: ${safeMessage(error)}`,
        );
      }
    }

    for (const event of events) {
      const payload = event.payload || {};
      try {
        let outcome = { ignored: true };
        if (
          (event.eventType === 'payment.captured' ||
            event.eventType === 'order.paid') &&
          payload.orderId
        ) {
          outcome = await this.reconcileOrder(payload.orderId, payload.paymentId);
        } else if (
          event.eventType === 'refund.processed' &&
          payload.refundPaymentId
        ) {
          outcome = await this.revokeRefundedPayment(payload.refundPaymentId);
        }
        await strapi.db.query(WEBHOOK_UID).update({
          where: { eventId: event.eventId },
          data: {
            status: outcome.pending
              ? 'received'
              : outcome.ignored
                ? 'ignored'
                : 'processed',
            processedAt: outcome.pending ? null : new Date().toISOString(),
            lastError: null,
          },
        });
        result.eventsChecked += 1;
      } catch (error) {
        result.failed += 1;
        await strapi.db.query(WEBHOOK_UID).update({
          where: { eventId: event.eventId },
          data: { status: 'failed', lastError: safeMessage(error) },
        });
        strapi.log.error(
          `Webhook recovery failed for ${event.eventId}: ${safeMessage(error)}`,
        );
      }
    }

    return result;
  },
}));
