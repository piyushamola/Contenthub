'use strict';

const assert = require('node:assert/strict');

const PRICING_UID = 'api::currency-pricing.currency-pricing';
const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';
const ORIGINAL_FIELDS = ['standardOriginalPrice', 'storyOriginalPrice'];
const CURRENT_FIELDS = ['standardPrice', 'storyPrice'];

// Called by the existing real Strapi/HTTP gate with its isolated database.
module.exports = async function checkOriginalPricing(app, user, celebration, request, token) {
  const inr = await app.documents(PRICING_UID).create({ data: {
    currency: 'INR', standardPrice: 9, storyPrice: 36,
  } });
  const usd = await app.documents(PRICING_UID).create({ data: {
    currency: 'USD', standardPrice: 1, storyPrice: 5,
  } });
  let eur = null;
  const previous = await app.db.query(CELEBRATION_UID).findOne({ where: { documentId: celebration.documentId } });
  let story;
  async function expectPricing(standardOriginal, storyOriginal) {
    const standard = await request('/celebration-payments/pricing', { token });
    const storyPrices = await request('/celebration-payments/pricing?product=story', { token });
    assert.equal(standard.status, 200);
    assert.equal(storyPrices.status, 200);
    assert.deepEqual(standard.body, { INR: 900, USD: 100, originalINR: standardOriginal[0], originalUSD: standardOriginal[1] });
    assert.deepEqual(storyPrices.body, { INR: 3600, USD: 500, originalINR: storyOriginal[0], originalUSD: storyOriginal[1] });
  }
  try {
    const savedInr = await app.db.query(PRICING_UID).findOne({ where: { documentId: inr.documentId } });
    for (const field of ORIGINAL_FIELDS) assert.equal(savedInr[field], null, 'Existing pricing without originals must not acquire a default discount');
    await expectPricing([null, null], [null, null]);
    await app.documents(PRICING_UID).update({ documentId: inr.documentId, data: {
      standardOriginalPrice: 18, storyOriginalPrice: 72,
    } });
    await app.documents(PRICING_UID).update({ documentId: usd.documentId, data: {
      standardOriginalPrice: 2.5, storyOriginalPrice: 10,
    } });
    await expectPricing([1800, 250], [7200, 1000]);

    story = await app.service('api::happy-birthday.birthday-story').create(user.id, 'IN', require('node:crypto').randomUUID());
    for (const [documentId, slug, amounts, originals, journeyType] of [
      [celebration.documentId, celebration.customroute, [900, 100], [1800, 250], 'standard'],
      [story.documentId, story.slug, [3600, 500], [7200, 1000], 'story'],
    ]) {
      for (const [index, country, currency] of [[0, 'IN', 'INR'], [1, 'US', 'USD']]) {
        await app.db.query(CELEBRATION_UID).updateMany({ where: { documentId }, data: { country } });
        const oppositeCountry = country === 'IN' ? 'US' : 'IN';
        const access = await request(`/celebration-payments/access/${slug}?country=${oppositeCountry}`, { token });
        assert.equal(access.status, 200);
        assert.equal(access.body.journeyType, journeyType);
        assert.equal(access.body.amountPaise, amounts[index]);
        assert.equal(access.body.currency, currency);
        assert.equal(access.body.originalAmountPaise, originals[index]);
        assert.equal(access.body.unlocked, false, 'A comparison price cannot grant paid access');
      }
      for (const country of [null, 'India']) {
        await app.db.query(CELEBRATION_UID).updateMany({ where: { documentId }, data: { country } });
        for (const [index, fallback, currency] of [[0, 'in', 'INR'], [1, 'US', 'USD']]) {
          const access = await request(`/celebration-payments/access/${slug}?country=${fallback}`, { token });
          assert.equal(access.status, 200);
          assert.equal(access.body.journeyType, journeyType);
          assert.equal(access.body.amountPaise, amounts[index]);
          assert.equal(access.body.currency, currency);
          assert.equal(access.body.originalAmountPaise, originals[index]);
          assert.equal(access.body.unlocked, false);
        }
      }
      for (const query of ['', '?country=India', '?country=IN&country=US', '?country[code]=IN']) {
        const access = await request(`/celebration-payments/access/${slug}${query}`, { token });
        assert.equal(access.status, 200);
        assert.equal(access.body.currency, 'USD');
        assert.equal(access.body.amountPaise, amounts[1]);
        assert.equal(access.body.originalAmountPaise, originals[1]);
      }
      const unauthorized = await request(`/celebration-payments/access/${slug}?country=IN`);
      assert.equal(unauthorized.status, 403, 'Country hints do not make the server-only access route public');
    }

    eur = await app.documents(PRICING_UID).create({ data: {
      currency: 'EUR', standardPrice: 3.25, standardOriginalPrice: 6.5,
      storyPrice: 8.75, storyOriginalPrice: 17.5,
    } });
    for (const [documentId, slug, amount, original] of [
      [celebration.documentId, celebration.customroute, 325, 650],
      [story.documentId, story.slug, 875, 1750],
    ]) {
      await app.db.query(CELEBRATION_UID).updateMany({ where: { documentId }, data: { country: 'BG' } });
      const access = await request(`/celebration-payments/access/${slug}?country=US`, { token });
      assert.equal(access.status, 200);
      assert.equal(access.body.currency, 'EUR');
      assert.equal(access.body.amountPaise, amount);
      assert.equal(access.body.originalAmountPaise, original);
      assert.equal(access.body.unlocked, false, 'Regional currency selection cannot grant paid access');
      const unauthorized = await request(`/celebration-payments/access/${slug}?country=BG`);
      assert.equal(unauthorized.status, 403);
    }
    await app.documents(PRICING_UID).delete({ documentId: eur.documentId });
    eur = null;
    for (const [slug, amount] of [[celebration.customroute, 100], [story.slug, 500]]) {
      const fallback = await request(`/celebration-payments/access/${slug}?country=IN`, { token });
      assert.equal(fallback.status, 200);
      assert.equal(fallback.body.currency, 'USD');
      assert.equal(fallback.body.amountPaise, amount, 'Unset EUR prices preserve the international fallback');
      assert.equal(fallback.body.unlocked, false);
    }

    await app.documents(PRICING_UID).update({ documentId: inr.documentId, data: {
      standardOriginalPrice: 9, storyOriginalPrice: 36,
    } });
    await app.documents(PRICING_UID).update({ documentId: usd.documentId, data: {
      standardOriginalPrice: 0.99, storyOriginalPrice: 4.99,
    } });
    await expectPricing([null, null], [null, null]);

    // Reject current-price fractions before a database can round them into
    // a different charge. A rejected write must leave saved prices untouched.
    for (const field of CURRENT_FIELDS) {
      const before = await app.db.query(PRICING_UID).findOne({ where: { documentId: inr.documentId } });
      await assert.rejects(() => app.documents(PRICING_UID).update({
        documentId: inr.documentId, data: { [field]: Number(before[field]) + 0.001 },
      }), /two decimal places/i);
      const after = await app.db.query(PRICING_UID).findOne({ where: { documentId: inr.documentId } });
      assert.equal(after[field], before[field]);
    }

    // Invalid display metadata is ignored rather than blocking a valid current
    // checkout price. This must happen before PostgreSQL rounds decimal inputs.
    await app.documents(PRICING_UID).update({ documentId: inr.documentId, data: {
      standardOriginalPrice: 18.001, storyOriginalPrice: 72.001,
    } });
    await app.documents(PRICING_UID).update({ documentId: usd.documentId, data: {
      standardOriginalPrice: 2.501, storyOriginalPrice: 10.001,
    } });
    await expectPricing([null, null], [null, null]);
    for (const field of ORIGINAL_FIELDS) {
      for (const invalid of [0, -1, 'not-a-price']) {
        await assert.rejects(() => app.documents(PRICING_UID).update({ documentId: inr.documentId, data: { [field]: invalid } }));
      }
    }
    await app.documents(PRICING_UID).update({ documentId: inr.documentId, data: Object.fromEntries(ORIGINAL_FIELDS.map(field => [field, null])) });
    await app.documents(PRICING_UID).update({ documentId: usd.documentId, data: Object.fromEntries(ORIGINAL_FIELDS.map(field => [field, null])) });
    const cleared = await app.db.query(PRICING_UID).findOne({ where: { documentId: inr.documentId } });
    for (const field of ORIGINAL_FIELDS) assert.equal(cleared[field], null);
    await expectPricing([null, null], [null, null]);
  } finally {
    await app.db.query(CELEBRATION_UID).updateMany({ where: { documentId: celebration.documentId }, data: { country: previous.country } });
    if (story) await app.documents(CELEBRATION_UID).delete({ documentId: story.documentId });
    if (eur) await app.documents(PRICING_UID).delete({ documentId: eur.documentId });
    await app.documents(PRICING_UID).delete({ documentId: inr.documentId });
    await app.documents(PRICING_UID).delete({ documentId: usd.documentId });
  }
  console.log('PASS: currency-pricing persists, clears and updates through real Strapi; INR/USD/Bulgarian EUR Standard and Story HTTP quotes retain current charges and permissions.');
};
