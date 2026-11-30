'use strict';

const { errors } = require('@strapi/utils');

const CURRENT_FIELDS = [
  'indiaPriceRupees',
  'otherCountriesPriceUsd',
  'storyIndiaPriceRupees',
  'storyOtherCountriesPriceUsd',
  'fireflyGardenIndiaPriceRupees',
  'fireflyGardenOtherCountriesPriceUsd',
];
const OPTIONAL_CURRENT_FIELDS = [
  'ukPriceGbp',
  'europePriceEur',
  'pakistanPricePkr',
  'storyUkPriceGbp',
  'storyEuropePriceEur',
  'storyPakistanPricePkr',
];
const ORIGINAL_FIELDS = [
  'indiaOriginalPriceRupees',
  'otherCountriesOriginalPriceUsd',
  'ukOriginalPriceGbp',
  'europeOriginalPriceEur',
  'pakistanOriginalPricePkr',
  'storyIndiaOriginalPriceRupees',
  'storyOtherCountriesOriginalPriceUsd',
  'storyUkOriginalPriceGbp',
  'storyEuropeOriginalPriceEur',
  'storyPakistanOriginalPricePkr',
  'fireflyGardenIndiaOriginalPriceRupees',
  'fireflyGardenOtherCountriesOriginalPriceUsd',
];

function usesMinorUnits(value) {
  if (!['number', 'string'].includes(typeof value) || value === '') return false;
  const amount = Number(value);
  const minor = Math.round(amount * 100);
  return Number.isFinite(amount) && amount > 0 && Number.isSafeInteger(minor) &&
    Math.abs(amount * 100 - minor) <= 0.000001;
}

function validatePrices(event) {
  const data = event.params?.data;
  if (!data) return;
  // Validate before PostgreSQL can round a decimal column to two places.
  // A required current price must never silently become a different charge.
  for (const field of CURRENT_FIELDS) {
    if (Object.hasOwn(data, field) && !usesMinorUnits(data[field])) {
      throw new errors.ValidationError(`${field} must be a positive amount with at most two decimal places`);
    }
  }
  for (const field of OPTIONAL_CURRENT_FIELDS) {
    if (Object.hasOwn(data, field) && data[field] !== null && data[field] !== undefined && data[field] !== '' && !usesMinorUnits(data[field])) {
      throw new errors.ValidationError(`${field} must be a positive amount with at most two decimal places`);
    }
  }
  // Optional comparisons do not change checkout amounts. Ignore invalid
  // precision instead of turning a rounded value into an advertised discount.
  for (const field of ORIGINAL_FIELDS) {
    const value = data[field];
    if (['number', 'string'].includes(typeof value) && Number.isFinite(Number(value)) &&
        Number(value) > 0 && !usesMinorUnits(value)) data[field] = null;
  }
}

function notifyFrontendPriceRevalidation() {
  const frontendUrl = process.env.FRONTEND_URL;
  const secret = process.env.REVALIDATE_SECRET;
  if (!frontendUrl || !secret || typeof fetch !== 'function') return;
  void fetch(`${frontendUrl.replace(/\/$/, '')}/api/revalidate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-revalidate-secret': secret,
    },
    body: JSON.stringify({ event: 'entry.update', model: 'premium-pricing' }),
  }).catch(() => {});
}

module.exports = {
  beforeCreate: validatePrices,
  beforeUpdate: validatePrices,
  beforeUpdateMany: validatePrices,
  afterCreate: notifyFrontendPriceRevalidation,
  afterUpdate: notifyFrontendPriceRevalidation,
};
