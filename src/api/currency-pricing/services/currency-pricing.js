'use strict';

const { createCoreService } = require('@strapi/strapi').factories;

const UID = 'api::currency-pricing.currency-pricing';
const MAX_ORDER_AMOUNT = 2_147_483_647;
const SUPPORTED_CURRENCIES = new Set(['INR', 'USD', 'GBP', 'EUR', 'PKR', 'PHP', 'IDR', 'MYR', 'SGD']);

const DEFAULT_STANDARD_PRICES = Object.freeze({ INR: 900, USD: 100, originalINR: null, originalUSD: null });
const DEFAULT_STORY_PRICES = Object.freeze({ INR: 3600, USD: 500, originalINR: null, originalUSD: null });
const DEFAULT_FIREFLY_PRICES = Object.freeze({ INR: 9900, USD: 500, originalINR: null, originalUSD: null });

const DEFAULT_PPP_CURRENCY_PRICES = Object.freeze([
  { currency: 'INR', standardPrice: 18, standardOriginalPrice: 27, storyPrice: 45, storyOriginalPrice: 68, fireflyPrice: 99, fireflyOriginalPrice: 149 },
  { currency: 'PKR', standardPrice: 60, standardOriginalPrice: 90, storyPrice: 550, storyOriginalPrice: 825, fireflyPrice: 750, fireflyOriginalPrice: 1125 },
  { currency: 'PHP', standardPrice: 49, standardOriginalPrice: 74, storyPrice: 119, storyOriginalPrice: 179, fireflyPrice: 174, fireflyOriginalPrice: 261 },
  { currency: 'IDR', standardPrice: 15000, standardOriginalPrice: 22500, storyPrice: 32000, storyOriginalPrice: 48000, fireflyPrice: 50000, fireflyOriginalPrice: 75000 },
  { currency: 'MYR', standardPrice: 4, standardOriginalPrice: 6, storyPrice: 9, storyOriginalPrice: 13.5, fireflyPrice: 11.2, fireflyOriginalPrice: 16.8 },
  { currency: 'SGD', standardPrice: 1.99, standardOriginalPrice: 2.99, storyPrice: 2.7, storyOriginalPrice: 4.05, fireflyPrice: 3.5, fireflyOriginalPrice: 5.25 },
  { currency: 'GBP', standardPrice: 0.99, standardOriginalPrice: 1.49, storyPrice: 1.59, storyOriginalPrice: 2.39, fireflyPrice: 2.1, fireflyOriginalPrice: 3.15 },
  { currency: 'EUR', standardPrice: 0.99, standardOriginalPrice: 1.49, storyPrice: 2.99, storyOriginalPrice: 4.49, fireflyPrice: 5, fireflyOriginalPrice: 7.5 },
  { currency: 'USD', standardPrice: 1, standardOriginalPrice: 1.5, storyPrice: 2.99, storyOriginalPrice: 4.49, fireflyPrice: 5, fireflyOriginalPrice: 7.5 },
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
