'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const purchaseFactory = require('../src/api/celebration-purchase/services/celebration-purchase');
const { celebrationLockFixture } = require('./helpers/celebration-lock-fixture.cjs');

const PURCHASE_UID = 'api::celebration-purchase.celebration-purchase';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';
const PRICING_UID = 'api::currency-pricing.currency-pricing';
const WEBHOOK_UID = 'api::payment-webhook-event.payment-webhook-event';
const PURCHASE_ID = '00000000-0000-4000-8000-000000000001';

// These doubles stop at the database and provider boundaries. Every assertion
// calls the real service API; the integration suite covers actual Strapi writes.
function fixture({ celebration = {}, purchase = {}, prices = { INR: 900, USD: 100 }, onLock } = {}) {
  const celebrationRow = celebration === null ? null : {
    documentId: 'celebration-1',
    customroute: 'regression-birthday',
    owner: { id: 42 },
    country: 'IN',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    publishedAt: new Date().toISOString(),
    premiumUnlocked: false,
    erasureRequestedAt: null,
    ...celebration,
  };
  const purchaseRow = {
    purchaseId: PURCHASE_ID,
    celebrationDocumentId: 'celebration-1',
    celebrationSlug: 'regression-birthday',
    productType: 'premium',
    razorpayOrderId: 'order_1',
    amountPaise: 900,
    currency: 'INR',
    status: 'created',
    ...purchase,
  };
  const rows = {
    [CELEBRATION_UID]: celebrationRow ? [celebrationRow] : [],
    [PURCHASE_UID]: [purchaseRow],
    [WEBHOOK_UID]: [],
  };
  function matches(row, where) {
    return Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === 'object') {
        if ('$eqi' in expected) return row[key]?.toLowerCase() === expected.$eqi;
        if ('$notNull' in expected) return row[key] != null;
        if ('$ne' in expected) return row[key] !== expected.$ne;
        if ('$in' in expected) return expected.$in.includes(row[key]);
        assert.fail(`Unsupported fixture filter for ${key}`);
      }
      return row[key] === expected;
    });
  }
  const events = [];
  const service = purchaseFactory({
    strapi: {
      log: { info: line => events.push(JSON.parse(line)) },
      contentType: (uid) => ({ uid }),
      service: (uid) => {
        if (uid === PRICING_UID) return { currentPrices: async () => prices, storySettings: async () => prices };
        if (uid === 'api::happy-birthday.birthday-story') return {
          findBySlug: async () => null,
          owned: async () => celebrationRow,
          snapshot: async () => ({ slug: celebrationRow.customroute }),
        };
        assert.fail(`Unexpected service ${uid}`);
      },
      db: celebrationLockFixture({
        query: (uid) => {
          assert.ok(rows[uid], `Unexpected query ${uid}`);
          return {
            findOne: async ({ where }) => rows[uid].find((row) => matches(row, where)) || null,
            create: async ({ data }) => {
              const row = { ...data };
              rows[uid].push(row);
              return row;
            },
            update: async ({ where, data }) => {
              const row = rows[uid].find((candidate) => matches(candidate, where));
              assert.ok(row, 'Update must target an existing fixture row');
              Object.assign(row, data);
              return row;
            },
            updateMany: async ({ where, data }) => {
              const found = rows[uid].filter((row) => matches(row, where));
              found.forEach((row) => Object.assign(row, data));
              return { count: found.length };
            },
          };
        },
      }, { onLock }),
    },
  });
  const payment = {
    id: 'pay_1', order_id: 'order_1', amount: 900, currency: 'INR',
    status: 'captured', created_at: Math.floor(Date.now() / 1000),
  };
  const order = { id: 'order_1', amount: 900, currency: 'INR', status: 'paid' };
  const providerCalls = [];
  service.razorpay = async (endpoint) => {
    providerCalls.push(endpoint);
    if (endpoint === '/payments/pay_1') return payment;
    if (endpoint === '/orders/order_1') return order;
    assert.fail(`Unexpected provider call ${endpoint}`);
  };
  return { events, service, celebration: celebrationRow, purchase: purchaseRow, payment, order, rows, providerCalls };
}

test('checkout rejects invalid owners, ids, demos, expired and missing celebrations before charging', async (t) => {
  const cases = [
    { name: 'missing login', ownerId: undefined, message: /logged-in creator/ },
    { name: 'another owner', ownerId: 43, message: /logged-in creator/ },
    { name: 'string owner id', ownerId: '42', message: /logged-in creator/ },
    { name: 'invalid purchase id', purchaseId: 'bad-id', message: /valid purchase id/ },
    { name: 'expired', celebration: { expiresAt: new Date(Date.now() - 60_000).toISOString() }, message: /expired/ },
    { name: 'demo', celebration: { customroute: 'elena' }, slug: 'elena', message: /do not require payment/ },
    { name: 'deleted', celebration: null, message: /not found/ },
  ];
  for (const item of cases) await t.test(item.name, async () => {
    const f = fixture({ celebration: item.celebration });
    await assert.rejects(f.service.createOrder({
      slug: item.slug || 'regression-birthday', purchaseId: item.purchaseId || PURCHASE_ID,
      ownerId: Object.hasOwn(item, 'ownerId') ? item.ownerId : 42,
    }), item.message);
    assert.deepEqual(f.providerCalls, []);
    assert.equal(f.rows[PURCHASE_UID].length, 1);
  });
});

test('checkout cannot reuse another celebration payment attempt', async () => {
  const f = fixture({ purchase: { celebrationDocumentId: 'someone-elses-celebration' } });
  await assert.rejects(f.service.createOrder({
    slug: f.celebration.customroute, purchaseId: PURCHASE_ID, ownerId: 42,
  }), /another celebration/);
  assert.deepEqual(f.providerCalls, []);
});

test('Story checkout rejects an old draft schedule for both new and existing orders without provider calls', async () => {
  for (const existingOrder of [false, true]) {
    const f = fixture({
      celebration: { journeyType: 'story', storyFirstPublishedAt: null, expiresAt: null, triggerAt: new Date(Date.now() - 60_000).toISOString() },
      purchase: { productType: 'story' },
    });
    if (!existingOrder) f.rows[PURCHASE_UID].length = 0;
    await assert.rejects(f.service.createOrder({ slug: f.celebration.customroute, purchaseId: PURCHASE_ID, ownerId: 42 }), /clear the scheduled time/);
    assert.deepEqual(f.providerCalls, []);
    assert.equal(f.rows[PURCHASE_UID].length, existingOrder ? 1 : 0);
    if (existingOrder) assert.equal(f.purchase.status, 'created');
  }
});

test('a Story with a corrected future time or no schedule can reuse its original checkout', async () => {
  for (const triggerAt of [null, new Date(Date.now() + 3_600_000).toISOString()]) {
    const f = fixture({
      celebration: { journeyType: 'story', storyFirstPublishedAt: null, expiresAt: null, triggerAt },
      purchase: { productType: 'story' },
    });
    const order = await f.service.createOrder({ slug: f.celebration.customroute, purchaseId: PURCHASE_ID, ownerId: 42 });
    assert.equal(order.orderId, 'order_1');
    assert.equal(order.purchaseId, PURCHASE_ID);
    assert.deepEqual(f.providerCalls, []);
  }
});

test('payment verification rejects tampered signatures and mismatched orders without contacting provider', async () => {
  for (const signature of ['', 'wrong', 'a'.repeat(64)]) {
    const f = fixture();
    await assert.rejects(f.service.verifyPayment({
      purchaseId: PURCHASE_ID, orderId: 'order_1', paymentId: 'pay_1', signature,
    }), /signature is invalid/);
    assert.equal(f.celebration.premiumUnlocked, false);
    assert.deepEqual(f.providerCalls, []);
  }
  const f = fixture();
  await assert.rejects(f.service.verifyPayment({ purchaseId: PURCHASE_ID, orderId: 'order_other' }), /does not match/);
  assert.deepEqual(f.providerCalls, []);
});

test('a signed payment is unlocked only after the provider confirms capture and the paid order', async () => {
  const f = fixture();
  const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update('order_1|pay_1').digest('hex');
  const createdAtMs = Date.parse(f.celebration.createdAt);
  const access = await f.service.verifyPayment({
    purchaseId: PURCHASE_ID, orderId: 'order_1', paymentId: 'pay_1', signature,
  });
  assert.equal(access.unlocked, true);
  assert.deepEqual(access.features, ['video', 'collage']);
  assert.equal(f.celebration.premiumPaymentId, 'pay_1');
  assert.equal(Date.parse(f.celebration.expiresAt) - createdAtMs, 7 * 24 * 60 * 60 * 1000, 'Paid Standard Premium celebration lasts 7 days');
  assert.equal(f.purchase.status, 'paid');
  assert.deepEqual(f.providerCalls, ['/payments/pay_1', '/orders/order_1']);
});

test('wrong provider amount, currency, authorization or order status never grants access', async (t) => {
  const cases = [
    ['payment amount', 'payment', 'amount', 1],
    ['payment currency', 'payment', 'currency', 'USD'],
    ['authorization without capture', 'payment', 'status', 'authorized'],
    ['order amount', 'order', 'amount', 1],
    ['order currency', 'order', 'currency', 'USD'],
    ['unpaid order', 'order', 'status', 'attempted'],
  ];
  for (const [name, target, key, value] of cases) await t.test(name, async () => {
    const f = fixture();
    f[target][key] = value;
    const result = await f.service.reconcileCapturedPurchase(f.purchase, 'pay_1');
    assert.equal(result.pending, true);
    assert.equal(f.celebration.premiumUnlocked, false);
    assert.equal(f.purchase.status, 'created');
  });
  const f = fixture();
  f.payment.order_id = 'order_other';
  await assert.rejects(f.service.reconcileCapturedPurchase(f.purchase, 'pay_1'), /does not belong/);
  assert.equal(f.celebration.premiumUnlocked, false);
});

test('captured payments after deletion or expiry are recorded for refund without restoring access', async (t) => {
  for (const celebration of [null, { expiresAt: new Date(Date.now() - 60_000).toISOString() }]) {
    await t.test(celebration ? 'expired' : 'deleted', async () => {
      const f = fixture({ celebration });
      const access = await f.service.grantCapturedPurchase(f.purchase, f.payment);
      assert.equal(access.unlocked, false);
      assert.equal(access.expired, true);
      assert.equal(f.purchase.status, 'paid');
      assert.match(f.purchase.failureReason, /review for refund/);
      if (f.celebration) assert.equal(f.celebration.premiumUnlocked, false);
    });
  }
});

test('capture rechecks an erasure committed before the stable-row lock was acquired', async () => {
  const f = fixture({ onLock: async () => { f.celebration.erasureRequestedAt = '2026-11-14T00:00:00.000Z'; } });
  const access = await f.service.grantCapturedPurchase(f.purchase, f.payment);
  assert.equal(access.unlocked, false);
  assert.equal(access.expired, true);
  assert.equal(f.celebration.premiumUnlocked, false);
  assert.equal(f.purchase.status, 'paid');
  assert.match(f.purchase.failureReason, /review for refund/);
});

test('a failed capture lock leaves entitlement and purchase writes for a later retry', async () => {
  const f = fixture({ onLock: async () => { throw new Error('Lock unavailable'); } });
  await assert.rejects(f.service.grantCapturedPurchase(f.purchase, f.payment), /Lock unavailable/);
  assert.equal(f.celebration.premiumUnlocked, false);
  assert.equal(f.purchase.status, 'created');
  assert.equal(f.purchase.razorpayPaymentId, undefined);
});

test('capture retries are idempotent and duplicate captures preserve the original entitlement', async () => {
  const f = fixture();
  await f.service.grantCapturedPurchase(f.purchase, f.payment);
  const expiry = f.celebration.expiresAt;
  const again = await f.service.grantCapturedPurchase(f.purchase, f.payment);
  assert.equal(again.duplicatePayment, false);
  const duplicate = { ...f.purchase, purchaseId: '00000000-0000-4000-8000-000000000002' };
  f.rows[PURCHASE_UID].push(duplicate);
  const result = await f.service.grantCapturedPurchase(duplicate, { ...f.payment, id: 'pay_duplicate' });
  assert.equal(result.duplicatePayment, true);
  assert.equal(f.celebration.premiumPaymentId, 'pay_1');
  assert.equal(f.celebration.expiresAt, expiry);
  assert.match(duplicate.failureReason, /Duplicate captured payment/);
});

test('refunds revoke access only for a full refund of the canonical payment', async (t) => {
  for (const [name, refunded, canonical, revoked] of [
    ['partial refund', 100, 'pay_1', false],
    ['full refund', 900, 'pay_1', true],
    ['duplicate payment refund', 900, 'pay_original', false],
  ]) await t.test(name, async () => {
    const f = fixture({
      celebration: { premiumUnlocked: true, premiumPaymentId: canonical },
      purchase: { status: 'paid', razorpayPaymentId: 'pay_1' },
    });
    f.payment.amount_refunded = refunded;
    const result = await f.service.revokeRefundedPayment('pay_1');
    assert.equal(result.entitlementRevoked, revoked);
    assert.equal(f.celebration.premiumUnlocked, !revoked);
    assert.equal(f.purchase.status, refunded === 900 ? 'refunded' : 'paid');
  });
});

test('duplicate webhooks do not grant twice, and failed webhook processing can be retried', async () => {
  const f = fixture();
  const request = {
    eventId: 'event_1',
    event: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } } },
  };
  const provider = f.service.razorpay;
  f.service.razorpay = async () => { throw new Error('Provider temporarily unavailable'); };
  await assert.rejects(f.service.processWebhook(request), /temporarily unavailable/);
  assert.equal(f.rows[WEBHOOK_UID][0].status, 'failed');
  assert.equal(f.celebration.premiumUnlocked, false);
  f.service.razorpay = provider;
  assert.equal((await f.service.processWebhook(request)).unlocked, true);
  assert.equal(f.rows[WEBHOOK_UID][0].status, 'processed');
  const providerCalls = f.providerCalls.length;
  assert.deepEqual(await f.service.processWebhook(request), { duplicate: true });
  assert.equal(f.providerCalls.length, providerCalls);
  assert.equal(f.rows[WEBHOOK_UID].length, 1);
});

test('free, paid, expired and unpublished access return the expected capabilities', () => {
  const f = fixture();
  const prices = { INR: 900, USD: 100 };
  const free = f.service.accessFor(f.celebration, prices);
  assert.deepEqual(free.features, ['collage']);
  assert.equal(free.ownerId, 42);
  const standard = { ...f.celebration, journeyType: 'standard', storyIsPublished: true };
  assert.equal(f.service.accessFor(standard, prices).standardVideoAvailable, true);
  for (const unusable of [
    { celebrationStatus: 'paused' },
    { triggerAt: new Date(Date.now() + 60_000).toISOString() },
    { expiresAt: '2000-01-01T00:00:00.000Z' },
    { storyIsPublished: false },
    { journeyType: 'story' },
  ]) assert.equal(f.service.accessFor({ ...standard, ...unusable }, prices).standardVideoAvailable, false);
  assert.deepEqual(f.service.accessFor({ ...f.celebration, premiumUnlocked: true }, prices).features, ['video', 'collage']);
  assert.equal(f.service.accessFor({ ...f.celebration, premiumUnlocked: true, expiresAt: '2000-01-01' }, prices).unlocked, false);
  const story = { ...f.celebration, journeyType: 'story', premiumUnlocked: true };
  assert.deepEqual(f.service.accessFor(story, prices).features, []);
  assert.deepEqual(f.service.accessFor({ ...story, storyIsPublished: true }, prices).features, ['video', 'pdf']);
  assert.equal(f.service.accessFor({ ...story, storyIsPublished: true, storyExpiredAt: new Date().toISOString() }, prices).unlocked, false);
});

test('public access exposes the stored content version without changing entitlements', () => {
  const f = fixture({ celebration: { updatedAt: '2026-10-13T12:00:00.000Z' } });
  const prices = { INR: 900, USD: 100 };
  const access = f.service.accessFor(f.celebration, prices);
  assert.equal(access.contentVersion, '2026-10-13T12:00:00.000Z');
  assert.equal(access.unlocked, false);
  assert.deepEqual(access.features, ['collage']);
  assert.equal(f.service.accessFor({ ...f.celebration, updatedAt: new Date('2026-10-13T12:00:01Z') }, prices).contentVersion, '2026-10-13T12:00:01.000Z');
  assert.equal(f.service.accessFor({ ...f.celebration, updatedAt: undefined }, prices).contentVersion, null);
});

test('access compares an original against the exact product and currency quote without changing permissions', () => {
  const f = fixture();
  for (const journeyType of ['standard', 'story']) {
    for (const [country, currency, amount, original] of [['IN', 'INR', 900, 1800], ['US', 'USD', 100, 250]]) {
      const celebration = { ...f.celebration, country, journeyType };
      const prices = { INR: 900, USD: 100, originalINR: 1800, originalUSD: 250 };
      const access = f.service.accessFor(celebration, prices);
      assert.equal(access.amountPaise, amount);
      assert.equal(access.currency, currency);
      assert.equal(access.originalAmountPaise, original);
      assert.equal(access.unlocked, false);
      assert.deepEqual(access.features, journeyType === 'story' ? [] : ['collage']);
      for (const invalid of [undefined, null, amount, amount - 1, '9999', NaN, Infinity, 1.5]) {
        assert.equal(f.service.accessFor(celebration, { ...prices, [`original${currency}`]: invalid }).originalAmountPaise, null);
      }
    }
  }
});

test('Bulgarian Standard and Story quotes use EUR without changing access or trusted-country rules', () => {
  const prices = { INR: 900, USD: 199, EUR: 449, originalUSD: 399, originalEUR: 899 };
  const f = fixture();
  for (const journeyType of ['standard', 'story']) {
    const celebration = { ...f.celebration, journeyType, country: ' bg ' };
    const access = f.service.accessFor(celebration, prices, 'US');
    assert.equal(access.currency, 'EUR');
    assert.equal(access.amountPaise, 449);
    assert.equal(access.originalAmountPaise, 899);
    assert.equal(access.unlocked, false);
    assert.deepEqual(access.features, journeyType === 'story' ? [] : ['collage']);
    for (const EUR of [undefined, null, 0, -1, 1.5, NaN, Infinity]) {
      const fallback = f.service.accessFor(celebration, { ...prices, EUR }, 'IN');
      assert.equal(fallback.currency, 'USD');
      assert.equal(fallback.amountPaise, 199);
      assert.equal(fallback.originalAmountPaise, 399);
      assert.equal(fallback.unlocked, false);
    }
    const legacy = f.service.accessFor({ ...celebration, country: null }, prices, 'BG');
    assert.equal(legacy.currency, 'EUR');
    assert.equal(legacy.amountPaise, 449);
    const savedUS = f.service.accessFor({ ...celebration, country: 'US' }, prices, 'BG');
    assert.equal(savedUS.currency, 'USD', 'A Bulgarian visitor cannot replace a saved US billing country');
  }
  assert.deepEqual(f.providerCalls, []);
});

test('access uses the trusted country fallback only when the saved billing country is missing or invalid', async () => {
  const prices = { INR: 900, USD: 100, originalINR: 1800, originalUSD: 250 };
  for (const journeyType of ['standard', 'story']) {
    for (const country of [undefined, null, '', 'India', 'I', '123']) {
      const f = fixture({ celebration: { journeyType, country }, prices });
      for (const [fallback, currency, amount, original] of [['IN', 'INR', 900, 1800], ['US', 'USD', 100, 250]]) {
        const access = await f.service.getAccess(f.celebration.customroute, fallback);
        assert.equal(access.currency, currency);
        assert.equal(access.amountPaise, amount);
        assert.equal(access.originalAmountPaise, original);
        assert.equal(access.unlocked, false);
        assert.deepEqual(access.features, journeyType === 'story' ? [] : ['collage']);
      }
      const withoutFallback = await f.service.getAccess(f.celebration.customroute);
      assert.equal(withoutFallback.currency, 'USD', 'Readers without a visitor country retain their existing behavior');
      assert.equal(withoutFallback.amountPaise, 100);
      assert.deepEqual(f.providerCalls, []);
    }
    for (const [country, fallback, currency, amount] of [[' in ', 'US', 'INR', 900], ['US', 'IN', 'USD', 100]]) {
      const f = fixture({ celebration: { journeyType, country }, prices });
      const access = await f.service.getAccess(f.celebration.customroute, fallback);
      assert.equal(access.currency, currency);
      assert.equal(access.amountPaise, amount, 'A visitor cannot override a valid saved billing country');
    }
  }
});

test('pending Story access uses its saved currency and amount when displaying an original', async () => {
  const f = fixture({
    celebration: { journeyType: 'story', country: 'BG' },
    purchase: { productType: 'story', currency: 'USD', amountPaise: 900 },
    prices: { INR: 3600, USD: 700, EUR: 749, originalINR: 7200, originalUSD: 1000, originalEUR: 1499 },
  });
  const quoted = await f.service.getAccess(f.celebration.customroute, 'IN');
  assert.equal(quoted.amountPaise, 900);
  assert.equal(quoted.currency, 'USD');
  assert.equal(quoted.originalAmountPaise, 1000);
  assert.equal(f.purchase.amountPaise, 900);
  for (const amount of [1000, 1100]) {
    f.purchase.amountPaise = amount;
    const access = await f.service.getAccess(f.celebration.customroute);
    assert.equal(access.amountPaise, amount);
    assert.equal(access.originalAmountPaise, null);
  }
  assert.deepEqual(f.providerCalls, [], 'Reading comparison metadata never contacts the provider');
});


test('Story checkout creates and reuses an owned order without an early-delivery acknowledgment', async t => {
  const previousKey = process.env.RAZORPAY_KEY_ID;
  const previousSecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_ID = 'rzp_test_dummy';
  process.env.RAZORPAY_KEY_SECRET = 'dummy-secret';
  t.after(() => {
    if (previousKey === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = previousKey;
    if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = previousSecret;
  });
  const f = fixture({ celebration: { journeyType: 'story', expiresAt: null } });
  f.rows[PURCHASE_UID].length = 0;
  const providerOrders = [];
  f.service.razorpay = async (endpoint, options) => {
    assert.equal(endpoint, '/orders');
    providerOrders.push(JSON.parse(options.body));
    return { id: 'order_without_ack', status: 'created' };
  };
  const input = { slug: f.celebration.customroute, purchaseId: PURCHASE_ID, ownerId: 42 };
  const first = await f.service.createOrder(input);
  const retry = await f.service.createOrder(input);
  assert.deepEqual(retry, first);
  assert.equal(first.amount, 900);
  assert.equal(first.currency, 'INR');
  assert.equal(providerOrders.length, 1);
  assert.deepEqual(f.events.map(e => [e.stage, e.product, e.amountMinor, e.currency]),
    [["order_created", "story", 900, "INR"]]);
  assert.equal(f.rows[PURCHASE_UID].length, 1);
  assert.equal(f.rows[PURCHASE_UID][0].status, 'created');
  assert.equal(Object.hasOwn(f.rows[PURCHASE_UID][0], 'checkoutDisclosure'), false);
  assert.equal(Object.hasOwn(f.rows[PURCHASE_UID][0], 'contractConfirmationState'), false);
});

test('a celebration pending scheduled cleanup cannot start checkout', async () => {
  const f = fixture({ celebration: { erasureRequestedAt: new Date().toISOString() } });
  await assert.rejects(f.service.createOrder({ slug: f.celebration.customroute, purchaseId: PURCHASE_ID, ownerId: 42 }), /not found/);
  assert.deepEqual(f.providerCalls, []);
});

test("verified capture and upgrade use the same private lifecycle key across retries", async () => {
  const f = fixture();
  await f.service.reconcileCapturedPurchase(f.purchase, f.payment.id);
  await f.service.reconcileCapturedPurchase(f.purchase, f.payment.id);
  assert.deepEqual([...new Set(f.events.map(e => e.stage))], ["capture_verified", "upgraded"]);
  assert.equal(new Set(f.events.map(e => e.orderKey)).size, 1);
  assert.match(f.events[0].orderKey, /^[a-f0-9]{32}$/);
  for (const value of [PURCHASE_ID, f.payment.id, f.order.id, f.celebration.customroute])
    assert.equal(JSON.stringify(f.events).includes(value), false);
});

test("a failed grant stays distinguishable from an unverified payment", async () => {
  const f = fixture({ onLock: async () => { throw new Error("Lock unavailable"); } });
  f.payment.status = "authorized";
  await f.service.reconcileCapturedPurchase(f.purchase, f.payment.id);
  f.payment.status = "captured";
  await assert.rejects(f.service.reconcileCapturedPurchase(f.purchase, f.payment.id), /Lock unavailable/);
  assert.deepEqual(f.events.map(e => e.stage), ["verification_pending", "capture_verified", "fulfilment_failed"]);
});
