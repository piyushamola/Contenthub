'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const currencyLifecycle = require('../src/api/currency-pricing/content-types/currency-pricing/lifecycles');

for (const hook of ['beforeCreate', 'beforeUpdate', 'beforeUpdateMany']) {
  test(`currency-pricing ${hook} preserves exact minor-unit prices, normalizes currency codes, and clears over-precise originals`, () => {
    const valid = {
      currency: ' php ',
      standardPrice: 49,
      standardOriginalPrice: 149,
      storyPrice: 99,
      storyOriginalPrice: 249.999,
      fireflyPrice: '109.25',
      fireflyOriginalPrice: '158.999',
      note: 'Keep this value',
    };
    currencyLifecycle[hook]({ params: { data: valid } });
    assert.equal(valid.currency, 'PHP');
    assert.equal(valid.standardPrice, 49);
    assert.equal(valid.standardOriginalPrice, 149);
    assert.equal(valid.storyPrice, 99);
    assert.equal(valid.storyOriginalPrice, null);
    assert.equal(valid.fireflyPrice, '109.25');
    assert.equal(valid.fireflyOriginalPrice, null);
    assert.equal(valid.note, 'Keep this value');

    const cleared = { fireflyPrice: null, fireflyOriginalPrice: null };
    currencyLifecycle[hook]({ params: { data: cleared } });
    assert.deepEqual(cleared, { fireflyPrice: null, fireflyOriginalPrice: null });
  });

  test(`currency-pricing ${hook} rejects invalid currency codes and invalid current prices`, () => {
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

    for (const field of ['standardPrice', 'storyPrice']) {
      for (const value of [9.001, '1.999', 0, -1, null, true, {}, 'not-a-price', Infinity, Number.MAX_SAFE_INTEGER]) {
        const data = { currency: 'MYR', standardPrice: 4, storyPrice: 8, [field]: value };
        const before = structuredClone(data);
        assert.throws(
          () => currencyLifecycle[hook]({ params: { data } }),
          (error) => error.name === 'ValidationError' && /two decimal places/i.test(error.message),
        );
        assert.deepEqual(data, before);
      }
    }
  });
}
