'use strict';

const assert = require('node:assert/strict');
const { snapshot, hash, id } = require('../../src/migration/snapshot');
const { stage, inspect, apply, validate, stageName } = require('../../scripts/migration/database.cjs');

module.exports = async function migrationRegression(app) {
  assert.equal(process.env.REGRESSION_DISPOSABLE_POSTGRES, 'true');
  assert.equal(process.env.DATABASE_HOST, '127.0.0.1');
  const knex = app.db.connection;
  const connection = await knex.client.acquireConnection();
  const query = connection.query.bind(connection);
  const pages = new Map();
  const store = {
    run:'isolated',
    async savePage(data) { const key=hash(data); pages.set(key,data); return key; },
    async page(key) { return pages.get(key); },
  };
  try {
    await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const info = await snapshot(query,store,'public','cloud',()=>{});
    await query('COMMIT');
    const order = await inspect(query,info,'public');
    assert.ok(order.includes('up_users_role_lnk') && order.includes('files_related_mph'));
    const table = info.tables.find(t=>t.name==='up_users');
    assert.ok(table.count > 0);
    const mappings = new Map();
    for (const page of info.tables.find(t=>t.name==='files').pages) {
      for (const file of JSON.parse(await store.page(page.digest))) {
        mappings.set(file.url,'https://my-moments-media.s3.ap-southeast-2.amazonaws.com/railway/' + file.hash + file.ext);
      }
    }
    // Use an isolated destination shaped by the real Strapi database.
    await query('CREATE SCHEMA rehearsal');
    for (const name of order) {
      await query('CREATE TABLE rehearsal.' + id(name) + ' AS SELECT * FROM public.' + id(name) + ' WITH NO DATA');
    }
    const interrupted = {...store, async page(key) {
      if (key === table.pages[0].digest) throw Error('interrupted');
      return store.page(key);
    }};
    await assert.rejects(stage(query,info,interrupted,mappings,'rehearsal',()=>{}),/interrupted/);
    await stage(query,info,store,mappings,'rehearsal',()=>{});
    await stage(query,info,store,mappings,'rehearsal',()=>{});
    const failed = async (sql,values) => {
      if (sql.startsWith('INSERT INTO "rehearsal"."up_users"')) throw Error('interrupted apply');
      return query(sql,values);
    };
    await assert.rejects(apply(failed,info,'rehearsal',order),/interrupted apply/);
    assert.equal((await query('SELECT * FROM rehearsal.up_users')).rowCount,0);
    await apply(query,info,'rehearsal',order);
    await apply(query,info,'rehearsal',order);
    await validate(query,info,'rehearsal',true);
    assert.equal((await query('SELECT * FROM rehearsal.up_users')).rowCount,table.count);
    const diff = await query('SELECT id,document_id,created_at FROM public.happy_birthdays EXCEPT SELECT id,document_id,created_at FROM rehearsal.happy_birthdays');
    assert.equal(diff.rowCount,0);
    await query('DELETE FROM rehearsal.up_users');
    await assert.rejects(validate(query,info,'rehearsal',true), /differs/);
    assert.ok(stageName(info).startsWith('migration_'));
  } finally {
    await knex.client.releaseConnection(connection);
  }
};
