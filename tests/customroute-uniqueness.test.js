'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lifecycles = require('../src/api/happy-birthday/content-types/happy-birthday/lifecycles');
const { RESERVED } = require('../src/api/happy-birthday/utils/birthday-story');

const UID = 'api::happy-birthday.happy-birthday';

test('happy-birthday lifecycles normalize customroute to lowercase and reject case-insensitive duplicates across documents', async () => {
  const rows = [
    { id: 1, documentId: 'doc-pk-noor', customroute: 'happy-birthday-noor' },
  ];
  const previousStrapi = globalThis.strapi;
  globalThis.strapi = {
    db: {
      query: (uid) => {
        assert.equal(uid, UID);
        return {
          findOne: async ({ where }) => {
            if (where.id) return rows.find((r) => r.id === where.id) || null;
            const target = String(where.customroute?.$eqi || '').toLowerCase();
            const excludeDoc = where.documentId?.$ne;
            return (
              rows.find(
                (r) =>
                  r.customroute.toLowerCase() === target &&
                  (!excludeDoc || r.documentId !== excludeDoc),
              ) || null
            );
          },
        };
      },
    },
  };

  try {
    // 1. Different document trying to claim "Happy-Birthday-Noor" must fail
    await assert.rejects(
      () =>
        lifecycles.beforeCreate({
          params: { data: { documentId: 'doc-us-noor', customroute: 'Happy-Birthday-Noor' } },
        }),
      (error) => error.name === 'ValidationError' && /already taken/i.test(error.message),
    );

    // 2. Same documentId (Strapi v5 draft + published dual row) must succeed and lowercase the route
    const sameDocData = { documentId: 'doc-pk-noor', customroute: 'Happy-Birthday-Noor' };
    await lifecycles.beforeCreate({ params: { data: sameDocData } });
    assert.equal(sameDocData.customroute, 'happy-birthday-noor');

    // 3. Unique mixed-case slug on a brand-new document is normalized to lowercase
    const freshData = { documentId: 'doc-fresh', customroute: '  Happy-Birthday-Noor-2026  ' };
    await lifecycles.beforeCreate({ params: { data: freshData } });
    assert.equal(freshData.customroute, 'happy-birthday-noor-2026');

    // 4. Updating another row to collide case-insensitively must fail
    await assert.rejects(
      () =>
        lifecycles.beforeUpdate({
          params: {
            where: { documentId: 'doc-fresh' },
            data: { customroute: 'HAPPY-BIRTHDAY-NOOR' },
          },
        }),
      (error) => error.name === 'ValidationError' && /already taken/i.test(error.message),
    );
  } finally {
    globalThis.strapi = previousStrapi;
  }
});

test('reserved routes include api, admin, create, dashboard, login, commercial landing pages, and demo slugs', () => {
  for (const route of ['api', 'admin', 'create', 'dashboard', 'login', 'register', 'cookies', 'group-birthday-card', 'virtual-birthday-card', 'birthday-website-maker', 'mike', 'matt', 'elena']) {
    assert.equal(RESERVED.has(route), true, `Expected ${route} to be reserved`);
  }
});
