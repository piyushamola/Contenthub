'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const lifecycle = require('../src/api/premium-pricing/content-types/premium-pricing/lifecycles');
const currencyLifecycle = require('../src/api/currency-pricing/content-types/currency-pricing/lifecycles');

const current = { indiaPriceRupees: 9, otherCountriesPriceUsd: 1, storyIndiaPriceRupees: 36, storyOtherCountriesPriceUsd: 5 };
const optionalCurrent = {
  ukPriceGbp: 0.99,
  europePriceEur: 0.99,
  pakistanPricePkr: 60,
  storyUkPriceGbp: 2.49,
  storyEuropePriceEur: 2.99,
  storyPakistanPricePkr: 150,
};
const originals = {
  indiaOriginalPriceRupees: 18.001,
  otherCountriesOriginalPriceUsd: '2.501',
  ukOriginalPriceGbp: 4.991,
  europeOriginalPriceEur: '5.501',
  pakistanOriginalPricePkr: 150.001,
  storyIndiaOriginalPriceRupees: 72.001,
  storyOtherCountriesOriginalPriceUsd: '10.001',
  storyUkOriginalPriceGbp: 9.991,
  storyEuropeOriginalPriceEur: '9.999',
  storyPakistanOriginalPricePkr: '350.999',
};

for (const hook of ['beforeCreate', 'beforeUpdate', 'beforeUpdateMany']) {
  test(`${hook} preserves exact minor-unit prices and valid optional originals`, () => {
    const data = { ...current, ...optionalCurrent, indiaPriceRupees: 0.29, otherCountriesPriceUsd: '1.99',
      indiaOriginalPriceRupees: 18, otherCountriesOriginalPriceUsd: '2.50',
      ukOriginalPriceGbp: 4.99, europeOriginalPriceEur: '5.50',
      storyIndiaOriginalPriceRupees: null, note: 'Unrelated data stays intact' };
    const before = structuredClone(data);
    lifecycle[hook]({ params: { data } });
    assert.deepEqual(data, before);
  });

  test(`${hook} rejects invalid current prices before a database can round the charge`, () => {
    for (const field of Object.keys(current)) {
      for (const value of [9.001, '1.999', 0, -1, null, true, {}, 'not-a-price', Infinity, Number.MAX_SAFE_INTEGER]) {
        const data = { ...current, ...originals, [field]: value };
        const before = structuredClone(data);
        assert.throws(() => lifecycle[hook]({ params: { data } }), error =>
          error.name === 'ValidationError' && /two decimal places/i.test(error.message));
        assert.deepEqual(data, before);
      }
    }
    for (const field of Object.keys(optionalCurrent)) {
      for (const value of [9.001, '1.999', 0, -1, true, {}, 'not-a-price', Infinity, Number.MAX_SAFE_INTEGER]) {
        const data = { ...current, ...optionalCurrent, ...originals, [field]: value };
        const before = structuredClone(data);
        assert.throws(() => lifecycle[hook]({ params: { data } }), error =>
          error.name === 'ValidationError' && /two decimal places/i.test(error.message));
        assert.deepEqual(data, before);
      }
    }
  });

  test(`${hook} clears over-precise display prices while preserving current charges`, () => {
    const data = { ...current, ...originals, note: 'Keep this value' };
    lifecycle[hook]({ params: { data } });
    for (const [field, value] of Object.entries(current)) assert.equal(data[field], value);
    for (const field of Object.keys(originals)) assert.equal(data[field], null);
    assert.equal(data.note, 'Keep this value');
  });
}

for (const hook of ['beforeCreate', 'beforeUpdate', 'beforeUpdateMany']) {
  test(`currency-pricing ${hook} validates prices and the currency code`, () => {
    const valid = {
      currency: ' php ',
      standardPrice: 49,
      standardOriginalPrice: 149,
      storyPrice: 99,
      storyOriginalPrice: 249.999,
      fireflyPrice: '109.25',
      fireflyOriginalPrice: '158.999',
    };
    currencyLifecycle[hook]({ params: { data: valid } });
    assert.equal(valid.currency, 'PHP');
    assert.equal(valid.standardPrice, 49);
    assert.equal(valid.standardOriginalPrice, 149);
    assert.equal(valid.storyPrice, 99);
    assert.equal(valid.storyOriginalPrice, null);
    assert.equal(valid.fireflyPrice, '109.25');
    assert.equal(valid.fireflyOriginalPrice, null);
    const cleared = { fireflyPrice: null, fireflyOriginalPrice: null };
    currencyLifecycle[hook]({ params: { data: cleared } });
    assert.deepEqual(cleared, { fireflyPrice: null, fireflyOriginalPrice: null });
    for (const invalid of [0, -1, '99.001', 21474836.48]) {
      assert.throws(
        () => currencyLifecycle[hook]({ params: { data: { fireflyPrice: invalid } } }),
        (error) => error.name === 'ValidationError' && /fireflyPrice/.test(error.message),
      );
    }

    assert.throws(
      () => currencyLifecycle[hook]({ params: { data: { currency: 'INVALID', standardPrice: 10, storyPrice: 20 } } }),
      (error) => error.name === 'ValidationError' && /currency must be one of/i.test(error.message),
    );
    assert.throws(
      () => currencyLifecycle[hook]({ params: { data: { currency: 'MYR', standardPrice: 4.999, storyPrice: 8 } } }),
      (error) => error.name === 'ValidationError' && /two decimal places/i.test(error.message),
    );
  });
}
