'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const currencyPricingFactory = require('../src/api/currency-pricing/services/currency-pricing');
const purchaseFactory = require('../src/api/celebration-purchase/services/celebration-purchase');

const PRICING_UID = 'api::currency-pricing.currency-pricing';
const PURCHASE_UID = 'api::celebration-purchase.celebration-purchase';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';

function fakeContentType(uid) {
  return { uid };
}

test('Currency pricing rows are converted from editable major units to payment minor units', async () => {
  let rows = [];
  const pricing = currencyPricingFactory({
    strapi: {
      contentType: fakeContentType,
      db: { query: () => ({ findMany: async () => rows }) },
    },
  });

  assert.deepEqual(await pricing.currentPrices(), { INR: 900, USD: 100, originalINR: null, originalUSD: null });
  rows = [
    { currency: 'INR', standardPrice: '18', storyPrice: '45' },
    { currency: 'USD', standardPrice: '5.50', storyPrice: '5' },
  ];
  assert.deepEqual(await pricing.currentPrices(), { INR: 1800, USD: 550, originalINR: null, originalUSD: null });
  rows = [
    { currency: 'INR', standardPrice: '18', storyPrice: '45' },
    { currency: 'USD', standardPrice: '5.50', storyPrice: '5' },
    { currency: 'GBP', standardPrice: '3.99', standardOriginalPrice: '7.99', storyPrice: '5' },
    { currency: 'EUR', standardPrice: '4.50', standardOriginalPrice: '9', storyPrice: '5' },
    { currency: 'PKR', standardPrice: '60', standardOriginalPrice: '150', storyPrice: '550' },
  ];
  assert.deepEqual(await pricing.currentPrices(), {
    INR: 1800,
    USD: 550,
    GBP: 399,
    EUR: 450,
    PKR: 6000,
    originalINR: null,
    originalUSD: null,
    originalGBP: 799,
    originalEUR: 900,
    originalPKR: 15000,
  });
  rows = [{ currency: 'INR', standardPrice: '18.001', storyPrice: '45' }];
  await assert.rejects(pricing.currentPrices(), /at most two decimal places/);
});

test('Firefly Garden uses currency-pricing rows and falls back safely when Firefly fields are unset', async () => {
  let rows = [];
  const pricing = currencyPricingFactory({
    strapi: {
      contentType: fakeContentType,
      db: { query: () => ({ findMany: async () => rows }) },
    },
  });
  const defaults = { INR: 9900, USD: 500, originalINR: null, originalUSD: null };
  assert.deepEqual(await pricing.fireflySettings(), defaults);
  rows = [
    { currency: 'INR', standardPrice: 18, storyPrice: 36, fireflyPrice: null },
    { currency: 'USD', standardPrice: 1, storyPrice: 7, fireflyPrice: null },
  ];
  assert.deepEqual(await pricing.fireflySettings(), defaults);
  rows[0].fireflyPrice = '104.25';
  rows[1].fireflyPrice = '7.49';
  assert.deepEqual(await pricing.fireflySettings(), { ...defaults, INR: 10425, USD: 749 });
  assert.deepEqual(await pricing.storySettings(), { ...defaults, INR: 3600, USD: 700 });
  for (const invalid of [0, '7.491', 21474836.48]) {
    rows[1].fireflyPrice = invalid;
    assert.equal(await pricing.fireflySettings(), null);
  }
});

for (const product of [
  { label: 'Standard Premium', method: 'currentPrices', currentField: 'standardPrice', originalField: 'standardOriginalPrice' },
  { label: 'Birthday Story', method: 'storySettings', currentField: 'storyPrice', originalField: 'storyOriginalPrice' },
  { label: 'Firefly Garden', method: 'fireflySettings', currentField: 'fireflyPrice', originalField: 'fireflyOriginalPrice' },
]) {
  test(`${product.label} originals are optional, validated display amounts for each currency`, async (t) => {
    const rows = [
      { currency: 'INR', standardPrice: '18', storyPrice: '18', fireflyPrice: '18' },
      { currency: 'USD', standardPrice: '5.50', storyPrice: '5.50', fireflyPrice: '5.50' },
    ];
    const pricing = currencyPricingFactory({
      strapi: {
        contentType: fakeContentType,
        db: { query: () => ({ findMany: async () => rows }) },
      },
    });
    const expected = { INR: 1800, USD: 550, originalINR: null, originalUSD: null };
    assert.deepEqual(await pricing[product.method](), expected);
    rows[0][product.originalField] = '36.25';
    rows[1][product.originalField] = 10;
    assert.deepEqual(await pricing[product.method](), { ...expected, originalINR: 3625, originalUSD: 1000 });

    for (const [index, currency, current] of [[0, 'INR', 18], [1, 'USD', 5.5]]) {
      for (const [label, value] of [
        ['missing', undefined], ['null', null], ['empty', ''], ['whitespace', '  '],
        ['invalid text', 'not-a-price'], ['zero', 0], ['negative', -1],
        ['nonfinite', Infinity], ['NaN', NaN], ['boolean', true], ['object', {}],
        ['three decimal places', '99.999'], ['unsafe amount', Number.MAX_SAFE_INTEGER],
        ['equal to current', current], ['lower than current', current - 0.01],
      ]) {
        await t.test(`${currency}: ${label} hides the original without changing current prices`, async () => {
          rows[index][product.originalField] = value;
          const result = await pricing[product.method]();
          assert.equal(result[`original${currency}`], null);
          assert.equal(result.INR, 1800);
          assert.equal(result.USD, 550);
        });
      }
    }
    rows[0][product.originalField] = '50';
    rows[0][product.currentField] = '18.001';
    if (product.method === 'fireflySettings') assert.equal(await pricing.fireflySettings(), null);
    else await assert.rejects(pricing[product.method](), /at most two decimal places/, 'A valid original cannot rescue an invalid charged price');
  });
}

test('Standard video download checkout uses current currency-pricing and preserves existing order amounts', async () => {
  const previousKeyId = process.env.RAZORPAY_KEY_ID;
  const previousKeySecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_ID = 'test_key';
  process.env.RAZORPAY_KEY_SECRET = 'test_secret';

  try {
    let rows = [
      { currency: 'INR', standardPrice: '18', standardOriginalPrice: '99', storyPrice: '45' },
      { currency: 'USD', standardPrice: '5', standardOriginalPrice: '12', storyPrice: '5' },
    ];
    const purchases = new Map();
    const celebration = {
      documentId: 'celebration-1',
      customroute: 'birthday-test',
      country: 'IN',
      owner: { id: 42 },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      premiumUnlocked: false,
    };
    const pricing = currencyPricingFactory({
      strapi: {
        contentType: fakeContentType,
        db: { query: () => ({ findMany: async () => rows }) },
      },
    });
    const strapi = {
      contentType: fakeContentType,
      service: (uid) => {
        assert.equal(uid, PRICING_UID);
        return pricing;
      },
      db: {
        query: (uid) => {
          if (uid === CELEBRATION_UID) {
            return { findOne: async () => celebration };
          }
          assert.equal(uid, PURCHASE_UID);
          return {
            findOne: async ({ where }) => purchases.get(where.purchaseId) || null,
            create: async ({ data }) => {
              purchases.set(data.purchaseId, { ...data });
            },
            update: async ({ where, data }) => {
              purchases.set(where.purchaseId, {
                ...purchases.get(where.purchaseId),
                ...data,
              });
            },
            updateMany: async ({ where, data }) => {
              const current = purchases.get(where.purchaseId);
              if (!current || current.status !== where.status) return { count: 0 };
              purchases.set(where.purchaseId, { ...current, ...data });
              return { count: 1 };
            },
          };
        },
      },
    };
    const purchase = purchaseFactory({ strapi });
    purchase.razorpay = async (endpoint, init) => {
      assert.equal(endpoint, '/orders');
      const body = JSON.parse(init.body);
      return { id: `order_new_${body.amount}`, status: 'created' };
    };

    const firstId = '00000000-0000-4000-8000-000000000001';
    purchases.set(firstId, {
      purchaseId: firstId, celebrationDocumentId: celebration.documentId,
      razorpayOrderId: 'order_existing_india', status: 'created', productType: 'premium',
      amountPaise: 1800, currency: 'INR',
    });
    const firstQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(firstQuote.amountPaise, 1800);
    const first = await purchase.createOrder({
      slug: celebration.customroute,
      purchaseId: firstId,
      country: 'US',
      ownerId: 42,
    });
    assert.equal(first.amount, 1800);
    assert.equal(first.currency, 'INR');

    rows = [
      { currency: 'INR', standardPrice: '36', standardOriginalPrice: '72', storyPrice: '45' },
      { currency: 'USD', standardPrice: '5', standardOriginalPrice: '10', storyPrice: '5' },
    ];
    const existing = await purchase.createOrder({
      slug: celebration.customroute,
      purchaseId: firstId,
      country: 'US',
      ownerId: 42,
    });
    assert.equal(existing.amount, 1800);
    const newQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(newQuote.amountPaise, 3600);
    const secondOrder = await purchase.createOrder({
      slug: celebration.customroute,
      purchaseId: '00000000-0000-4000-8000-000000000002',
      country: 'US',
      ownerId: 42,
    });
    assert.equal(secondOrder.amount, 3600);
    assert.equal(secondOrder.currency, 'INR');
    assert.equal(purchases.size, 2);

    celebration.country = 'US';
    const international = await purchase.getAccess(celebration.customroute, 'IN');
    assert.equal(international.amountPaise, 500);
    assert.equal(international.currency, 'USD');

    rows = [
      { currency: 'INR', standardPrice: '36', standardOriginalPrice: '72', storyPrice: '45' },
      { currency: 'USD', standardPrice: '5', standardOriginalPrice: '10', storyPrice: '5' },
      { currency: 'GBP', standardPrice: '3.99', standardOriginalPrice: '7.99', storyPrice: '5' },
      { currency: 'EUR', standardPrice: '4.49', standardOriginalPrice: '8.99', storyPrice: '5' },
      { currency: 'PKR', standardPrice: '60', standardOriginalPrice: '150', storyPrice: '550' },
    ];
    celebration.country = 'GB';
    const ukQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(ukQuote.amountPaise, 399);
    assert.equal(ukQuote.currency, 'GBP');
    assert.equal(ukQuote.originalAmountPaise, 799);

    celebration.country = 'DE';
    const euQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(euQuote.amountPaise, 449);
    assert.equal(euQuote.currency, 'EUR');
    assert.equal(euQuote.originalAmountPaise, 899);

    celebration.country = 'PK';
    const pkQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(pkQuote.amountPaise, 6000);
    assert.equal(pkQuote.currency, 'PKR');
    assert.equal(pkQuote.originalAmountPaise, 15000);

    for (const country of [null, 'India']) {
      celebration.country = country;
      const quote = await purchase.getAccess(celebration.customroute, 'IN');
      assert.equal(quote.amountPaise, 3600);
      assert.equal(quote.currency, 'INR');
      assert.equal(quote.originalAmountPaise, 7200);
    }

    celebration.country = 'BG';
    const bulgarianQuote = await purchase.getAccess(celebration.customroute, 'US');
    assert.equal(bulgarianQuote.currency, 'EUR');
    assert.equal(bulgarianQuote.amountPaise, 449);
    assert.equal(bulgarianQuote.originalAmountPaise, 899);
    const bulgarianPurchaseId = '00000000-0000-4000-8000-000000000006';
    purchases.set(bulgarianPurchaseId, {
      purchaseId: bulgarianPurchaseId, celebrationDocumentId: celebration.documentId,
      razorpayOrderId: 'order_existing_bulgaria', status: 'created', productType: 'premium',
      amountPaise: 449, currency: 'EUR',
    });

    rows.find((row) => row.currency === 'EUR').standardPrice = '6.49';
    const retriedBulgarianOrder = await purchase.createOrder({
      slug: celebration.customroute, purchaseId: bulgarianPurchaseId,
      country: 'IN', ownerId: 42,
    });
    assert.equal(retriedBulgarianOrder.currency, 'EUR');
    assert.equal(retriedBulgarianOrder.amount, 449, 'A retry retains the saved EUR order amount');
    const previousIndianOrder = await purchase.createOrder({
      slug: celebration.customroute, purchaseId: firstId,
      country: 'BG', ownerId: 42,
    });
    assert.equal(previousIndianOrder.currency, 'INR');
    assert.equal(previousIndianOrder.amount, 1800, 'Mapping changes never rewrite existing payment attempts');

    rows = rows.filter((row) => row.currency !== 'EUR');
    const missingEuroQuote = await purchase.getAccess(celebration.customroute, 'BG');
    assert.equal(missingEuroQuote.currency, 'USD');
    assert.equal(missingEuroQuote.amountPaise, 500);
    assert.equal(missingEuroQuote.originalAmountPaise, 1000);
  } finally {
    if (previousKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = previousKeyId;
    if (previousKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = previousKeySecret;
  }
});

test('currency-pricing collection rows extend Standard and Story prices for PH, ID, MY, and SG', async () => {
  const currencyRows = [
    { currency: 'INR', standardPrice: '18', standardOriginalPrice: '49', storyPrice: '45', storyOriginalPrice: '99' },
    { currency: 'USD', standardPrice: '1', standardOriginalPrice: '3', storyPrice: '2.99', storyOriginalPrice: '7' },
    { currency: 'PHP', standardPrice: '49', standardOriginalPrice: '149', storyPrice: '99', storyOriginalPrice: '249' },
    { currency: 'IDR', standardPrice: '15000', standardOriginalPrice: '39000', storyPrice: '29000', storyOriginalPrice: '69000' },
    { currency: 'MYR', standardPrice: '4', standardOriginalPrice: '12', storyPrice: '8', storyOriginalPrice: '19' },
    { currency: 'SGD', standardPrice: '1.99', standardOriginalPrice: '5', storyPrice: '3.99', storyOriginalPrice: '9' },
  ];
  const pricing = currencyPricingFactory({
    strapi: {
      contentType: fakeContentType,
      db: {
        query: (uid) => {
          assert.equal(uid, PRICING_UID);
          return { findMany: async () => currencyRows };
        },
      },
    },
  });

  const standard = await pricing.currentPrices();
  const story = await pricing.storySettings();
  assert.deepEqual(standard, {
    INR: 1800,
    USD: 100,
    PHP: 4900,
    IDR: 1500000,
    MYR: 400,
    SGD: 199,
    originalINR: 4900,
    originalUSD: 300,
    originalPHP: 14900,
    originalIDR: 3900000,
    originalMYR: 1200,
    originalSGD: 500,
  });
  assert.deepEqual(story, {
    INR: 4500,
    USD: 299,
    PHP: 9900,
    IDR: 2900000,
    MYR: 800,
    SGD: 399,
    originalINR: 9900,
    originalUSD: 700,
    originalPHP: 24900,
    originalIDR: 6900000,
    originalMYR: 1900,
    originalSGD: 900,
  });
});

test('currency-pricing Firefly amounts fall back to INR/USD defaults only when unset', async () => {
  const rows = [
    { currency: 'INR', standardPrice: 18, storyPrice: 45, fireflyPrice: '109.25', fireflyOriginalPrice: '159' },
    { currency: 'USD', standardPrice: 1, storyPrice: 3, fireflyPrice: null, fireflyOriginalPrice: null },
    { currency: 'GBP', standardPrice: 1, storyPrice: 2.49, fireflyPrice: 3.99, fireflyOriginalPrice: 7.99 },
    { currency: 'SGD', standardPrice: 1.99, storyPrice: 3.99, fireflyOriginalPrice: 12 },
  ];
  const pricing = currencyPricingFactory({
    strapi: {
      contentType: fakeContentType,
      db: { query: () => ({ findMany: async () => rows }) },
    },
  });
  const expected = {
    INR: 10925, originalINR: 15900,
    USD: 500, originalUSD: null,
    GBP: 399, originalGBP: 799,
  };
  assert.deepEqual(await pricing.fireflySettings(), expected);
  for (const invalidOriginal of [null, 109.25, 109, 199.999]) {
    rows[0].fireflyOriginalPrice = invalidOriginal;
    assert.deepEqual(await pricing.fireflySettings(), { ...expected, originalINR: null });
  }
  rows[0].fireflyPrice = '';
  assert.deepEqual(await pricing.fireflySettings(), { ...expected, INR: 9900, originalINR: null });
  for (const invalidCurrent of [0, '109.251', 21474836.48]) {
    rows[0].fireflyPrice = invalidCurrent;
    assert.equal(await pricing.fireflySettings(), null);
  }
});

test('default PPP currency rows set every original price to 60% more than the current price', () => {
  const service = currencyPricingFactory({ strapi: { contentType: fakeContentType } });
  const rows = service.getDefaultPppRows();
  assert.equal(rows.length, 9);
  for (const row of rows) {
    for (const [currentKey, originalKey] of [
      ['standardPrice', 'standardOriginalPrice'],
      ['storyPrice', 'storyOriginalPrice'],
      ['fireflyPrice', 'fireflyOriginalPrice'],
    ]) {
      const current = row[currentKey];
      const original = row[originalKey];
      const expectedMin = Math.floor(current * 1.6);
      const expectedMax = Math.ceil(current * 1.6 * 100) / 100;
      assert.ok(
        original >= expectedMin && original <= expectedMax,
        `${row.currency} ${originalKey} (${original}) should be ~1.6x ${currentKey} (${current})`,
      );
    }
  }
});
