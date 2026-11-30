'use strict';

const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');

const CELEBRATION = 'api::happy-birthday.happy-birthday';
const PURCHASE = 'api::celebration-purchase.celebration-purchase';
const PRICING = 'api::premium-pricing.premium-pricing';
const CURRENCY_PRICING = 'api::currency-pricing.currency-pricing';

module.exports = async function checkFireflyCheckout(app, user, request, token, otherId) {
  const checkout = app.service(PURCHASE);
  const provider = checkout.razorpay;
  const pricingDocuments = app.documents(PRICING);
  const currencyDocuments = app.documents(CURRENCY_PRICING);
  const currencyRows = [];
  const post = (route, body) => request(route, { token, method: 'POST', body });
  const pricingRoute = '/celebration-payments/pricing?product=story&presentation=firefly-garden';
  const slug = `firefly-${randomUUID().slice(0, 8)}`;
  const purchaseRequest = { slug, purchaseId: randomUUID(), country: 'US', ownerId: user.id };
  const calls = [];
  const orderId = `order_${slug}`;
  const paymentId = `pay_${slug}`;
  const orderAmount = 10725;
  let capturedAmount = orderAmount - 1;
  let refundAmount = 0;
  let draft;
  let pricingSettings;
  try {
    checkout.razorpay = async (route, options) => {
      calls.push(route);
      if (route === '/orders') {
        const payload = JSON.parse(options.body);
        assert.equal(payload.amount, orderAmount);
        assert.equal(payload.currency, 'INR');
        assert.equal(payload.notes.product, 'firefly_garden_v1');
        return { id: orderId, status: 'created' };
      }
      if (route === `/orders/${orderId}`) return { id: orderId, amount: orderAmount, currency: 'INR', status: 'paid' };
      if (route === `/payments/${paymentId}`) return {
        id: paymentId, order_id: orderId, amount: capturedAmount, currency: 'INR',
        status: 'captured', amount_refunded: refundAmount, created_at: Math.floor(Date.now() / 1000),
      };
      assert.fail(`Unexpected provider call ${route}`);
    };

    assert.equal((await request('/celebration-payments/pricing?product=story&presentation=unknown', { token })).status, 400);
    assert.equal((await request(pricingRoute)).status, 403);
    const pricing = await request(pricingRoute, { token });
    assert.equal(pricing.status, 200);
    assert.deepEqual(pricing.body, { INR: 9900, USD: 500, originalINR: null, originalUSD: null });
    pricingSettings = await pricingDocuments.create({ data: {
      storyIndiaPriceRupees: 45, storyOtherCountriesPriceUsd: 8,
    } });
    const setPrices = data => pricingDocuments.update({ documentId: pricingSettings.documentId, data });
    assert.equal(Number(pricingSettings.fireflyGardenIndiaPriceRupees), 99);
    assert.equal(Number(pricingSettings.fireflyGardenOtherCountriesPriceUsd), 5);
    await assert.rejects(setPrices({ fireflyGardenIndiaPriceRupees: 0 }));
    await assert.rejects(setPrices({ fireflyGardenOtherCountriesPriceUsd: 5.001 }), /two decimal places/);
    assert.deepEqual((await request(pricingRoute, { token })).body, pricing.body);
    await setPrices({ fireflyGardenOtherCountriesOriginalPriceUsd: 8.001 });
    assert.equal((await request(pricingRoute, { token })).body.originalUSD, null);
    await setPrices({ fireflyGardenIndiaOriginalPriceRupees: 149, fireflyGardenOtherCountriesOriginalPriceUsd: 8 });
    assert.deepEqual((await request(pricingRoute, { token })).body, { INR: 9900, USD: 500, originalINR: 14900, originalUSD: 800 });
    const indiaPricing = await currencyDocuments.create({ data: {
      currency: 'INR', standardPrice: 18, storyPrice: 45,
    } });
    currencyRows.push(indiaPricing);
    const usdPricing = await currencyDocuments.create({ data: {
      currency: 'USD', standardPrice: 1, storyPrice: 8,
    } });
    currencyRows.push(usdPricing);
    const setIndiaPrices = data => currencyDocuments.update({ documentId: indiaPricing.documentId, data });
    const setUsdPrices = data => currencyDocuments.update({ documentId: usdPricing.documentId, data });
    assert.deepEqual((await request(pricingRoute, { token })).body, { INR: 9900, USD: 500, originalINR: 14900, originalUSD: 800 });
    await setIndiaPrices({ fireflyPrice: 107.25, fireflyOriginalPrice: 159 });
    await setUsdPrices({ fireflyPrice: 6, fireflyOriginalPrice: 10 });
    await assert.rejects(setIndiaPrices({ fireflyPrice: 107.251 }), /two decimal places/);
    assert.deepEqual((await request(pricingRoute, { token })).body, { INR: orderAmount, USD: 600, originalINR: 15900, originalUSD: 1000 });

    const createRequest = { ownerId: user.id, country: 'IN', creationId: randomUUID(), storyPresentation: 'firefly-garden' };
    assert.equal((await post('/birthday-stories', { ...createRequest, storyPresentation: 'unknown' })).status, 400);
    const created = await post('/birthday-stories', createRequest);
    assert.equal(created.status, 200);
    draft = created.body;
    assert.equal(draft.storyPresentation, 'firefly-garden');
    assert.equal(draft.content.musicId, 'classic-celebration');
    assert.equal(draft.content.memories.length, 3);
    assert.equal((await post('/birthday-stories', { ...createRequest, storyPresentation: 'birthday-story' })).status, 400);
    const storyRoute = `/birthday-stories/${draft.documentId}`;
    assert.equal((await post(`${storyRoute}/read`, { ownerId: otherId })).status, 400);
    const save = (content, extras = {}) => post(`${storyRoute}/save`, { ownerId: user.id, content, revision: draft.revision, ...extras });
    const content = { ...draft.content, forName: 'Sky', hostName: 'Alex', slug };
    assert.equal((await save(content, { storyPresentation: 'birthday-story' })).status, 400);
    assert.equal((await save({ ...content, fireflyAvatar: 'unknown' })).status, 400);
    assert.equal((await save({ ...content, fireflyTheme: 'dusk' })).status, 400);
    assert.equal((await save({ ...content, fireflyGrill: 'salad' })).status, 400);
    assert.equal((await save({ ...content, memories: [{ photoId: 999999, caption: '', date: '' }] })).status, 400);
    const saved = await save(content);
    assert.equal(saved.status, 200);
    draft = saved.body;
    assert.equal((await post('/celebration-payments/orders', { ...purchaseRequest, ownerId: otherId })).status, 400);
    const missingAvatarOrder = await post('/celebration-payments/orders', purchaseRequest);
    assert.equal(missingAvatarOrder.status, 400);
    assert.match(missingAvatarOrder.body.error.message, /choose a male or female avatar/i);
    assert.equal(calls.length, 0, 'Invalid ownership and missing avatar must not reach Razorpay');
    const source = `/birthday-stories/from-standard/${slug}`;
    assert.equal((await post(source, { ownerId: user.id })).status, 400, 'Unpaid drafts cannot prefill Birthday Story');

    const photos = [];
    for (let index = 1; index <= 4; index++) {
      const photo = await app.db.query('plugin::upload.file').create({ data: {
        name: `firefly-${index}.jpg`, hash: randomUUID(), ext: '.jpg', mime: 'image/jpeg', size: 1,
        url: `/uploads/firefly-fixture-${index}.jpg`, provider: 'local',
      } });
      const attached = await post(`${storyRoute}/attach`, { ownerId: user.id, fileId: photo.id });
      assert.equal(attached.status, 200);
      photos.push(photo);
    }
    const memories = photos.map((photo, index) => ({ photoId: photo.id, caption: index ? `Memory ${index + 1}` : '', date: '' }));
    const incomplete = await save({ ...draft.content, fireflyAvatar: 'female', memories: memories.slice(0, 2) });
    assert.equal(incomplete.status, 200);
    draft = incomplete.body;
    const missingPhotosOrder = await post('/celebration-payments/orders', purchaseRequest);
    assert.equal(missingPhotosOrder.status, 400);
    assert.match(missingPhotosOrder.body.error.message, /memories must contain 3–5 items/i);
    assert.equal(calls.length, 0, 'Too few photos must not reach Razorpay');
    assert.equal((await save({ ...draft.content, memories: [...memories, ...memories.slice(0, 2)] })).status, 400);
    const letter = 'Here’s to more sunsets together.';
    const wheel = ['Plan a picnic', 'Choose a song', 'Make a wish'];
    const danceMusic = await app.db.query('plugin::upload.file').create({ data: {
      name: 'firefly-dance.mp3', hash: randomUUID(), ext: '.mp3', mime: 'audio/mpeg', size: 1,
      url: '/uploads/firefly-dance-fixture.mp3', provider: 'local',
    } });
    const danceAttachment = { fileId: danceMusic.id, duration: 90, kind: 'dance-track' };
    assert.equal((await post(`${storyRoute}/attach`, { ...danceAttachment, ownerId: otherId })).status, 400);
    assert.equal((await post(`${storyRoute}/attach`, { ...danceAttachment, ownerId: user.id, duration: 121 })).status, 400);
    assert.equal((await post(`${storyRoute}/attach`, { fileId: danceMusic.id, ownerId: user.id, duration: 10 })).status, 400);
    assert.equal((await save({ ...draft.content, fireflyDanceTrackId: danceMusic.id })).status, 400);
    const attachedDance = await post(`${storyRoute}/attach`, { ...danceAttachment, ownerId: user.id });
    assert.equal(attachedDance.status, 200);
    draft = attachedDance.body;
    const draftWithWheel = { ...draft.content, memories, musicId: 'upbeat-party', letter, quizEnabled: true,
      fireflyTheme: 'sunny', fireflyGrill: 'fish', fireflyDanceTrackId: danceMusic.id, scratchMessage: 'A secret picnic voucher.' };
    assert.equal((await save({ ...draftWithWheel, fireflyDanceTrackId: photos[0].id })).status, 400);
    const duplicateWheel = await save({ ...draftWithWheel, fireflyWheel: ['Same', 'same'] });
    assert.equal(duplicateWheel.status, 400);
    assert.match(duplicateWheel.body.error.message, /wheel options must be different/i);
    assert.equal((await save({ ...draftWithWheel, fireflyWheel: ['Lone choice'] })).status, 400);
    assert.equal((await save({ ...draftWithWheel, fireflyWheel: ['Valid', 'a'.repeat(33)] })).status, 400);
    assert.equal(calls.length, 0, 'Invalid wheel entries must not reach Razorpay');
    const photoSaved = await save({ ...draftWithWheel, fireflyWheel: wheel, quiz: [{ question: 'Old question', choices: ['One', 'Two'], correctIndex: 0 }] });
    assert.equal(photoSaved.status, 200);
    draft = photoSaved.body;
    const order = await post('/celebration-payments/orders', {
      ...purchaseRequest, storyPresentation: 'birthday-story', amountPaise: 1,
    });
    assert.equal(order.status, 200);
    assert.equal(order.body.amount, orderAmount);
    assert.equal(order.body.currency, 'INR');
    assert.equal(order.body.orderId, orderId);
    assert.equal((await app.documents(CELEBRATION).findOne({ documentId: draft.documentId, status: 'published' })), null);
    const privateEdit = await save({ ...draft.content, musicId: 'piano-wishes', fireflyAvatar: 'male', letter: 'Private rewrite',
      fireflyTheme: 'night', fireflyGrill: 'paneer', scratchMessage: 'A private rewrite of the gift.',
      fireflyWheel: ['A private choice', 'Another choice'], fireflyDanceTrackId: null,
      memories: [{ ...memories[0], caption: 'Unpublished edit' }, ...memories.slice(1)] });
    assert.equal(privateEdit.status, 200);

    await setIndiaPrices({ fireflyPrice: 108.25 });
    await setUsdPrices({ fireflyPrice: 6.75, fireflyOriginalPrice: null });
    const editedPricing = await request(pricingRoute, { token });
    assert.equal(editedPricing.status, 200);
    assert.deepEqual(editedPricing.body, { INR: 10825, USD: 675, originalINR: 15900, originalUSD: null });
    const storyPricing = await request('/celebration-payments/pricing?product=story', { token });
    assert.equal(storyPricing.status, 200);
    assert.deepEqual(storyPricing.body, { INR: 4500, USD: 800, originalINR: null, originalUSD: null });
    const pending = await request(`/celebration-payments/access/${slug}`, { token });
    assert.equal(pending.status, 200);
    assert.equal(pending.body.storyPresentation, 'firefly-garden');
    assert.equal(pending.body.amountPaise, orderAmount);
    assert.equal(pending.body.originalAmountPaise, 15900);
    assert.equal(pending.body.unlocked, false);
    const retry = await post('/celebration-payments/orders', { ...purchaseRequest, purchaseId: randomUUID() });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, order.body);
    assert.deepEqual(calls, ['/orders']);
    const signature = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`).digest('hex');
    const verification = { purchaseId: order.body.purchaseId, orderId, paymentId, signature };
    const mismatched = await post('/celebration-payments/verify', verification);
    assert.equal(mismatched.status, 200);
    assert.equal(mismatched.body.pending, true);
    assert.equal((await app.documents(CELEBRATION).findOne({ documentId: draft.documentId, status: 'published' })), null);
    capturedAmount = orderAmount;
    const paid = await post('/celebration-payments/verify', verification);
    assert.equal(paid.status, 200);
    assert.equal(paid.body.unlocked, true);
    assert.deepEqual(paid.body.features, []);
    const published = await app.documents(CELEBRATION).findOne({ documentId: draft.documentId, status: 'published' });
    assert.equal(published.storyPresentation, 'firefly-garden');
    assert.equal(published.storyPublishedContent.fireflyAvatar, 'female', 'Publication uses the charged avatar choice');
    assert.equal(published.storyPublishedContent.musicId, 'upbeat-party', 'Publication uses the charged soundtrack');
    assert.equal(published.storyPublishedContent.letter, letter);
    assert.equal(published.storyPublishedContent.fireflyTheme, 'sunny');
    assert.equal(published.storyPublishedContent.fireflyGrill, 'fish');
    assert.equal(published.storyPublishedContent.scratchMessage, 'A secret picnic voucher.');
    assert.deepEqual(published.storyPublishedContent.fireflyWheel, wheel);
    assert.deepEqual(published.storyPublishedContent.fireflyDanceTrack, {
      id: danceMusic.id, url: danceMusic.url, name: danceMusic.name, mime: 'audio/mpeg', duration: 90,
    });
    assert.equal(published.storyPublishedContent.quizEnabled, false);
    assert.deepEqual(published.storyPublishedContent.quiz, []);
    assert.deepEqual(published.storyPublishedContent.memories.map(memory => memory.photo.url), photos.map(photo => photo.url));
    assert.equal(published.storyPublishedContent.memories[0].caption, '', 'Publication uses the charged snapshot');
    assert.equal((await post(source, { ownerId: otherId })).status, 400);
    const copied = await post(source, { ownerId: user.id, country: 'IN' });
    assert.equal(copied.status, 200);
    assert.equal(copied.body.forName, 'Sky');
    assert.equal(copied.body.musicId, 'upbeat-party');
    assert.deepEqual(copied.body.photos, photos.map(({ url, name }, index) => ({ url, name, caption: memories[index].caption })));

    refundAmount = orderAmount;
    assert.deepEqual(await checkout.revokeRefundedPayment(paymentId), { refunded: true, entitlementRevoked: true });
    assert.equal((await app.documents(CELEBRATION).findOne({ documentId: draft.documentId, status: 'published' })), null);
    assert.equal((await post(source, { ownerId: user.id })).status, 400);
  } finally {
    checkout.razorpay = provider;
    for (const row of currencyRows) await currencyDocuments.delete({ documentId: row.documentId });
    if (pricingSettings) await pricingDocuments.delete({ documentId: pricingSettings.documentId });
    if (draft) await app.documents(CELEBRATION).delete({ documentId: draft.documentId });
  }
};
