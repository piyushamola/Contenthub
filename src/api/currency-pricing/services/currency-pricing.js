'use strict';

const { createCoreService } = require('@strapi/strapi').factories;

const UID = 'api::currency-pricing.currency-pricing';

const DEFAULT_PPP_CURRENCY_PRICES = Object.freeze([
  { currency: 'INR', standardPrice: 18, standardOriginalPrice: 27, storyPrice: 45, storyOriginalPrice: 68, fireflyPrice: 99, fireflyOriginalPrice: 149 },
  { currency: 'PKR', standardPrice: 60, standardOriginalPrice: 90, storyPrice: 550, storyOriginalPrice: 825, fireflyPrice: 720, fireflyOriginalPrice: 1080 },
  { currency: 'PHP', standardPrice: 49, standardOriginalPrice: 74, storyPrice: 119, storyOriginalPrice: 179, fireflyPrice: 155, fireflyOriginalPrice: 233 },
  { currency: 'IDR', standardPrice: 15000, standardOriginalPrice: 22500, storyPrice: 32000, storyOriginalPrice: 48000, fireflyPrice: 42000, fireflyOriginalPrice: 63000 },
  { currency: 'MYR', standardPrice: 4, standardOriginalPrice: 6, storyPrice: 9, storyOriginalPrice: 13.5, fireflyPrice: 11.5, fireflyOriginalPrice: 17.25 },
  { currency: 'SGD', standardPrice: 1.99, standardOriginalPrice: 2.99, storyPrice: 2.7, storyOriginalPrice: 4.05, fireflyPrice: 3.5, fireflyOriginalPrice: 5.25 },
  { currency: 'GBP', standardPrice: 0.99, standardOriginalPrice: 1.49, storyPrice: 1.59, storyOriginalPrice: 2.39, fireflyPrice: 2.05, fireflyOriginalPrice: 3.08 },
  { currency: 'EUR', standardPrice: 0.99, standardOriginalPrice: 1.49, storyPrice: 2.99, storyOriginalPrice: 4.49, fireflyPrice: 4, fireflyOriginalPrice: 6 },
  { currency: 'USD', standardPrice: 1, standardOriginalPrice: 1.5, storyPrice: 2.99, storyOriginalPrice: 4.49, fireflyPrice: 4, fireflyOriginalPrice: 6 },
]);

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
}));
