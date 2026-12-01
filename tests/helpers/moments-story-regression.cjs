'use strict';

const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');

const CELEBRATION = 'api::happy-birthday.happy-birthday';
const PURCHASE = 'api::celebration-purchase.celebration-purchase';

module.exports = async function checkMomentsStories(app, user, request, token, ownerToken, otherId) {
  const post = (route, body) => request(route, { token, method: 'POST', body });
  const create = (occasion, extra = {}) => post('/birthday-stories', {
    ownerId: user.id, country: 'IN', creationId: randomUUID(), occasion, ...extra,
  });
  const documents = app.documents(CELEBRATION);
  const checkout = app.service(PURCHASE);
  const provider = checkout.razorpay;
  const made = [];
  const files = [];
  const slug = `moments-${randomUUID()}`;
  const purchaseId = randomUUID();
  const orderId = `order_${purchaseId}`;
  const paymentId = `pay_${purchaseId}`;
  let quote;

  try {
    assert.equal((await create('graduation')).status, 400);
    assert.equal((await create('anniversary', { storyPresentation: 'firefly-garden' })).status, 400);
    for (const occasion of ['love', 'sorry']) {
      const created = await create(occasion);
      assert.equal(created.status, 200);
      const draft = created.body;
      made.push(draft.documentId);
      const newFields = {
        yesNoPrompt: 'Can we spend time together?',
        ...(occasion === 'love' && { togetherSince: '2020-02-29' }),
      };
      const save = (content) => post(`/birthday-stories/${draft.documentId}/save`, {
        ownerId: user.id, revision: draft.revision, content: { ...draft.content, ...content },
      });
      if (occasion === 'sorry') assert.equal((await save({ togetherSince: '2020-02-29' })).status, 400);
      const saved = await save(newFields);
      assert.equal(saved.status, 200);
      assert.equal(saved.body.occasion, occasion);
      for (const [key, value] of Object.entries(newFields)) assert.equal(saved.body.content[key], value);
    }

    const creationId = randomUUID();
    const created = await create('anniversary', { creationId });
    assert.equal(created.status, 200);
    let draft = created.body;
    made.push(draft.documentId);
    assert.equal(draft.occasion, 'anniversary');
    assert.equal((await create('anniversary', { creationId })).body.documentId, draft.documentId);
    assert.equal((await create('birthday', { creationId })).status, 400);
    const route = `/birthday-stories/${draft.documentId}`;
    assert.equal((await post(`${route}/read`, { ownerId: otherId })).status, 400);
    const save = (patch, extras = {}) => post(`${route}/save`, {
      ownerId: user.id, revision: draft.revision, content: { ...draft.content, ...patch }, ...extras,
    });
    assert.equal((await save({}, { occasion: 'birthday' })).status, 400);
    assert.equal((await save({ occasion: 'love' })).status, 400);
    for (const togetherSince of ['2024-02-30', '9999-01-01', '2024-1-1', null]) {
      assert.equal((await save({ togetherSince })).status, 400);
    }
    for (const yesNoPrompt of [42, 'x'.repeat(161)]) {
      assert.equal((await save({ yesNoPrompt })).status, 400);
    }
    assert.equal((await post(`${route}/read`, { ownerId: user.id })).body.revision, draft.revision);

    for (let index = 0; index < 3; index++) {
      const file = await app.db.query('plugin::upload.file').create({ data: {
        name: `moments-memory-${index}.jpg`, hash: randomUUID(), ext: '.jpg', mime: 'image/jpeg',
        size: 1, url: `/uploads/moments-memory-${index}.jpg`, provider: 'local',
      } });
      files.push(file);
      assert.equal((await post(`${route}/attach`, { ownerId: user.id, fileId: file.id })).status, 200);
    }
    const saved = await save({
      forName: 'Ari', hostName: 'Sam', slug, intro: 'It started with a hello.', greeting: 'Happy anniversary!',
      cakeMessage: 'Here is to more years together.', letter: 'Thank you for being you.',
      reasons: ['Your kindness', 'Your laugh', 'Our adventures'],
      memories: files.map((file, index) => ({ photoId: file.id, caption: `Memory ${index + 1}`, date: '' })),
      scratchMessage: 'Dinner is on me.',
      togetherSince: '2020-02-29', yesNoPrompt: '  Can we do it all again?  ',
    });
    assert.equal(saved.status, 200);
    draft = saved.body;
    assert.equal(draft.content.yesNoPrompt, 'Can we do it all again?');
    assert.equal((await post(`${route}/read`, { ownerId: user.id })).body.content.togetherSince, '2020-02-29');
    const dashboard = await request('/happy-birthdays/mine?pageSize=50', { token: ownerToken });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.body.data.find(item => item.documentId === draft.documentId)?.occasion, 'anniversary');

    checkout.razorpay = async (endpoint, options) => {
      if (endpoint === '/orders') {
        quote = JSON.parse(options.body);
        return { id: orderId, status: 'created' };
      }
      if (endpoint === `/orders/${orderId}`) return { id: orderId, amount: quote.amount, currency: quote.currency, status: 'paid' };
      if (endpoint === `/payments/${paymentId}`) return {
        id: paymentId, order_id: orderId, amount: quote.amount, currency: quote.currency,
        status: 'captured', amount_refunded: 0, created_at: Math.floor(Date.now() / 1000),
      };
      assert.fail(`Unexpected provider call ${endpoint}`);
    };
    const order = await post('/celebration-payments/orders', { slug, purchaseId, country: 'IN', ownerId: user.id });
    assert.equal(order.status, 200);
    const privateEdit = await save({ togetherSince: '', yesNoPrompt: 'Private change?' });
    assert.equal(privateEdit.status, 200);
    assert.equal(Object.hasOwn(privateEdit.body.content, 'togetherSince'), false);
    assert.equal(await documents.findOne({ documentId: draft.documentId, status: 'published' }), null);

    const signature = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`).digest('hex');
    const paid = await post('/celebration-payments/verify', { purchaseId: order.body.purchaseId, orderId, paymentId, signature });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.unlocked, true);
    const published = await request(`/happy-birthdays?status=published&filters[documentId][$eq]=${draft.documentId}`, { token });
    assert.equal(published.status, 200);
    const [recipient] = published.body.data;
    assert.equal(recipient.occasion, 'anniversary');
    assert.equal(recipient.storyPublishedContent.occasion, 'anniversary');
    assert.equal(recipient.storyPublishedContent.togetherSince, '2020-02-29');
    assert.equal(recipient.storyPublishedContent.yesNoPrompt, 'Can we do it all again?');
    assert.equal(Object.hasOwn(recipient, 'storyContent'), false);
    assert.equal((await request(`/happy-birthdays/${draft.documentId}`, {
      token, method: 'PUT', body: { data: { occasion: 'love' } },
    })).status, 403);

    assert.equal((await post(`${route}/updatePublished`, {
      ownerId: user.id, revision: privateEdit.body.revision, occasion: 'love',
    })).status, 400);
    const publishedChange = await post(`${route}/updatePublished`, {
      ownerId: user.id, revision: privateEdit.body.revision, occasion: 'anniversary',
    });
    assert.equal(publishedChange.status, 200);
    const updated = await documents.findOne({ documentId: draft.documentId, status: 'published' });
    assert.equal(updated.occasion, 'anniversary');
    assert.equal(updated.storyPublishedContent.yesNoPrompt, 'Private change?');
    assert.equal(Object.hasOwn(updated.storyPublishedContent, 'togetherSince'), false);
  } finally {
    checkout.razorpay = provider;
    await app.db.query(PURCHASE).deleteMany({ where: { purchaseId } });
    for (const documentId of made) await documents.delete({ documentId });
    for (const file of files) await app.db.query('plugin::upload.file').delete({ where: { id: file.id } });
  }
};
