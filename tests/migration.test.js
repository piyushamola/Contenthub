'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {allowed, archive, seal, open, id} = require('../src/migration/snapshot');
const {target} = require('../scripts/migration/run.cjs');
const {asset, rewrite, copyOne} = require('../scripts/migration/media.cjs');
const {orderTables} = require('../scripts/migration/database.cjs');

test('the encrypted archive rejects modification, swapping pages, public media bucket and wrong keys', async () => {
  const k = Buffer.alloc(32,2);
  const data = seal(k,'one','dummy private record');
  assert.equal(open(k,'one',data).toString(),'dummy private record');
  assert.throws(()=>open(k,'two',data));
  assert.throws(()=>open(Buffer.alloc(32), 'one', data));
  data[data.length-1] ^= 1;
  assert.throws(()=>open(k,'one',data));
  await assert.rejects(archive({MIGRATION_BUCKET:'my-moments-media'}),/separate/);
});

test('only application tables and their joins are transferable', () => {
  for (const name of ['files_related_mph','happy_birthdays_owner_lnk','abouts_cmps','up_users','up_users_role_lnk','payment_webhook_events']) assert.ok(allowed(name));
  for (const name of ['admin_users','strapi_core_store_settings','admin_roles_permissions_lnk','strapi_api_tokens','strapi_sessions']) assert.ok(!allowed(name));
  assert.throws(()=>id('public.users'));
  assert.throws(()=>target({}),/Railway/);
  assert.deepEqual(orderTables(['child','parent'],[{child:'child',parent:'parent'}]),['parent','child']);
  assert.throws(()=>orderTables(['parent'],[{child:'unknown',parent:'parent'}]),/External/);
  assert.throws(()=>orderTables(['a','b'],[{child:'a',parent:'b'},{child:'b',parent:'a'}]),/Circular/);
});

const host = 'https://my-moments-media.s3.ap-southeast-2.amazonaws.com/';
const file = {hash:'sample_123',ext:'.png',mime:'image/png',url:host+'cloud/sample_123.png'};
test('only trusted URLs are copied, including variants, without rounding embedded numbers', () => {
  const job = asset(file,'cloud');
  assert.equal(job.key,'railway/sample_123.png');
  const legacy = asset({...file,url:'/uploads/sample_123.png'},'cloud');
  assert.equal(legacy.sourceKey,null);
  for (const url of ['https://evil.invalid/sample_123.png',host+'railway/sample_123.png','//evil.invalid/sample_123.png']) {
    assert.throws(()=>asset({...file,url},'cloud'));
  }
  assert.throws(()=>asset({...file,path:'../outside'},'cloud'));
  const page = '{"large":9007199254740993,"url":"' + file.url + '"}';
  assert.equal(rewrite(page,new Map([[file.url,job.target]])),page.replace('/cloud/','/railway/'));
});

test('S3 copy requires the source version and refuses conflicting destinations on resume',async () => {
  const job = asset(file,'cloud');
  let object, copies = 0;
  const client = {async send(command) {
    const args = command.input;
    if (args.Key === job.sourceKey) return {ETag:'v1',ContentLength:33};
    if (args.CopySource) {
      assert.equal(args.IfNoneMatch,'*');
      assert.equal(args.CopySourceIfMatch,'v1');
      copies++;
      object = {Metadata:args.Metadata,ContentLength:33};
      return {};
    }
    if (!object) throw Object.assign(Error(),{$metadata:{httpStatusCode:404}});
    return object;
  }};
  await assert.rejects(copyOne(client,job,false),/Missing/);
  await copyOne(client,job,true);
  await copyOne(client,job,true);
  assert.equal(copies,1);
  object.Metadata = {};
  await assert.rejects(copyOne(client,job,true),/conflicting/);
  assert.equal(copies,1);
});

test('backup conversion preserves JSON, escapes, numeric precision, and nulls without running SQL',()=>{
  const {column,field}=require('../scripts/migration/from-backup.cjs');
  assert.equal(column('    id integer NOT NULL,').is_nullable,'NO');
  assert.equal(column('    name character varying(255),').character_maximum_length,255);
  assert.equal(field('9007199254740993','int8'),'9007199254740993');
  assert.equal(field('\\N','text'),'null');
  assert.equal(JSON.parse(field('a\\tb','text')),'a\tb');
  assert.throws(()=>field('1;DELETE','int4'));
  assert.equal(asset({hash:'logo',ext:'.svg+xml',mime:'image/svg+xml',url:'/uploads/logo.svg+xml'},'cloud').key,'railway/logo.svgxml');
});

test('staging distinguishes stale source metadata from new missing file links',()=>{
  const {staleKeys}=require('../scripts/migration/stage-local.cjs');
  const tables=['files','happy_birthdays'].map(name=>({name,pages:[{digest:name}]}));
  const data={files:[{id:1}],happy_birthdays:[{id:2,story_asset_metadata:{1:{},8:{}}}]};
  assert.deepEqual(staleKeys({tables},{page:k=>JSON.stringify(data[k])}),['2:8']);
});
