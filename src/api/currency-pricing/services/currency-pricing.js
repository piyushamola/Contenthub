'use strict';

const { createCoreService } = require('@strapi/strapi').factories;

const UID = 'api::currency-pricing.currency-pricing';
const MAX_ORDER_AMOUNT = 2_147_483_647;
const SUPPORTED_CURRENCIES = new Set(['INR', 'USD', 'GBP', 'EUR', 'PKR', 'PHP', 'IDR', 'MYR', 'SGD']);

const DEFAULT_STANDARD_PRICES = Object.freeze({ INR: 900, USD: 100, originalINR: null, originalUSD: null });
const DEFAULT_STORY_PRICES = Object.freeze({ INR: 3600, USD: 500, originalINR: null, originalUSD: null });
const DEFAULT_FIREFLY_PRICES = Object.freeze({ INR: 9900, USD: 500, originalINR: null, originalUSD: null });

const DEFAULT_PPP_CURRENCY_PRICES = Object.freeze([
  { currency: 'INR', standardPrice: 27, standardOriginalPrice: 43, storyPrice: 54, storyOriginalPrice: 86, fireflyPrice: 99, fireflyOriginalPrice: 158 },
  { currency: 'PKR', standardPrice: 480, standardOriginalPrice: 768, storyPrice: 600, storyOriginalPrice: 960, fireflyPrice: 750, fireflyOriginalPrice: 1200 },
  { currency: 'PHP', standardPrice: 110, standardOriginalPrice: 176, storyPrice: 140, storyOriginalPrice: 224, fireflyPrice: 175, fireflyOriginalPrice: 280 },
  { currency: 'IDR', standardPrice: 32000, standardOriginalPrice: 51200, storyPrice: 40000, storyOriginalPrice: 64000, fireflyPrice: 50000, fireflyOriginalPrice: 80000 },
  { currency: 'MYR', standardPrice: 7.2, standardOriginalPrice: 11.52, storyPrice: 9, storyOriginalPrice: 14.4, fireflyPrice: 11.2, fireflyOriginalPrice: 17.92 },
  { currency: 'SGD', standardPrice: 2.25, standardOriginalPrice: 3.6, storyPrice: 2.8, storyOriginalPrice: 4.48, fireflyPrice: 3.5, fireflyOriginalPrice: 5.6 },
  { currency: 'GBP', standardPrice: 1.35, standardOriginalPrice: 2.16, storyPrice: 1.65, storyOriginalPrice: 2.64, fireflyPrice: 2.1, fireflyOriginalPrice: 3.36 },
  { currency: 'EUR', standardPrice: 2, standardOriginalPrice: 3.2, storyPrice: 3, storyOriginalPrice: 4.8, fireflyPrice: 5, fireflyOriginalPrice: 8 },
  { currency: 'USD', standardPrice: 2, standardOriginalPrice: 3.2, storyPrice: 3, storyOriginalPrice: 4.8, fireflyPrice: 5, fireflyOriginalPrice: 8 },
]);

function toMinorUnits(value, label) {
  const amount = Number(value);
  const minorUnits = Math.round(amount * 100);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(minorUnits) ||
    Math.abs(amount * 100 - minorUnits) > 0.000001
  ) {
    throw new Error(`${label} must be a positive amount with at most two decimal places`);
  }
  return minorUnits;
}

function originalMinorUnits(value, currentAmount) {
  // Optional display metadata must never block checkout or change its amount.
  if (!['number', 'string'].includes(typeof value) || value === '') return null;
  try {
    const original = toMinorUnits(value, 'Original price');
    return original > currentAmount ? original : null;
  } catch {
    return null;
  }
}

function optionalCurrentMinorUnits(value, label) {
  if (value === null || value === undefined || value === '') return null;
  return toMinorUnits(value, label);
}

async function loadCurrencyPricingRows(strapi) {
  const query = strapi?.db?.query?.(UID);
  if (!query || typeof query.findMany !== 'function') return [];
  const rows = await query.findMany({
    select: [
      'currency',
      'standardPrice',
      'standardOriginalPrice',
      'storyPrice',
      'storyOriginalPrice',
      'fireflyPrice',
      'fireflyOriginalPrice',
    ],
  });
  return Array.isArray(rows) ? rows : [];
}

function applyCurrencyPricingRows(base, rows, product) {
  const result = { ...base };
  if (!rows.length) return result;
  const currentField = `${product}Price`;
  const originalField = `${product}OriginalPrice`;
  const isFirefly = product === 'firefly';
  for (const row of rows) {
    const currency = String(row?.currency || '').trim().toUpperCase();
    if (!SUPPORTED_CURRENCIES.has(currency)) continue;
    const label = `${currency} ${product} price`;
    const current = isFirefly
      ? optionalCurrentMinorUnits(row[currentField], label)
      : toMinorUnits(row[currentField], label);
    if (current === null) continue;
    if (isFirefly && current > MAX_ORDER_AMOUNT) {
      throw new Error(`${label} exceeds the maximum order amount`);
    }
    const original = originalMinorUnits(row[originalField], current);
    result[currency] = current;
    result[`original${currency}`] = original;
  }
  return result;
}

module.exports = createCoreService(UID, ({ strapi }) => ({
  getDefaultPppRows() {
    return DEFAULT_PPP_CURRENCY_PRICES;
  },

  async ensureDefaultPppRows() {
    const query = strapi.db?.query?.(UID);
    if (!query || typeof query.findMany !== 'function') return;
    const existing = await query.findMany({ select: ['currency'] });
    const existingCurrencies = new Set(
      (existing || []).map((row) => String(row.currency || '').trim().toUpperCase()),
    );
    for (const row of DEFAULT_PPP_CURRENCY_PRICES) {
      if (existingCurrencies.has(row.currency)) continue;
      if (strapi.documents) {
        await strapi.documents(UID).create({ data: row });
      } else if (typeof query.create === 'function') {
        await query.create({ data: row });
      }
    }
  },

  async fireflySettings() {
    const currencyRows = await loadCurrencyPricingRows(strapi);
    try {
      return applyCurrencyPricingRows(DEFAULT_FIREFLY_PRICES, currencyRows, 'firefly');
    } catch {
      return null;
    }
  },

  async storySettings() {
    const currencyRows = await loadCurrencyPricingRows(strapi);
    return applyCurrencyPricingRows(DEFAULT_STORY_PRICES, currencyRows, 'story');
  },

  async currentPrices() {
    const currencyRows = await loadCurrencyPricingRows(strapi);
    return applyCurrencyPricingRows(DEFAULT_STANDARD_PRICES, currencyRows, 'standard');
  },
}));
