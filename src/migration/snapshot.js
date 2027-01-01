'use strict';

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand, GetPublicAccessBlockCommand } = require('@aws-sdk/client-s3');

const MEDIA = 'my-moments-media';
const REGION = 'ap-southeast-2';
const hash = value => createHash('sha256').update(value).digest('hex');
const id = name => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw Error('Unsafe database identifier');
  return '"' + name + '"';
};
function check(ok, message) {
  if (!ok) throw Error('Migration: ' + message);
}
function failure(error) {
  const message = String(error.message);
  return message.startsWith('Migration: ') ? message : 'Operation failed (' + (error.code || error.name) + ')';
}
function seal(key, path, data) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(path));
  const body = Buffer.concat([cipher.update(gzipSync(data)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}
function open(key, path, data) {
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12));
  cipher.setAAD(Buffer.from(path));
  cipher.setAuthTag(data.subarray(12,28));
  return gunzipSync(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]));
}

async function archive(env) {
  const Bucket = env.MIGRATION_BUCKET;
  const run = env.MIGRATION_RUN;
  check(/^[a-z0-9-]{3,63}$/.test(Bucket || '') && Bucket !== MEDIA && Bucket !== env.AWS_BUCKET, 'Use a separate private migration bucket');
  check(/^[a-z0-9-]{6,48}$/.test(run || ''), 'Invalid MIGRATION_RUN');
  check(/^[a-f0-9]{64}$/i.test(env.MIGRATION_KEY || ''), 'MIGRATION_KEY must be 32 random bytes in hex');
  check(env.MIGRATION_ACCESS_KEY_ID && env.MIGRATION_SECRET_ACCESS_KEY, 'Missing private bucket credentials');
  const key = Buffer.from(env.MIGRATION_KEY, 'hex');
  const client = new S3Client({region: REGION, maxAttempts: 5, credentials: {
    accessKeyId: env.MIGRATION_ACCESS_KEY_ID, secretAccessKey: env.MIGRATION_SECRET_ACCESS_KEY
  }});
  const block = (await client.send(new GetPublicAccessBlockCommand({Bucket}))).PublicAccessBlockConfiguration;
  check(['BlockPublicAcls','IgnorePublicAcls','BlockPublicPolicy','RestrictPublicBuckets'].every(k => block?.[k]), 'Enable all four Block Public Access settings');
  const base = 'contenthub/v1/' + hash(key).slice(0,16) + '/';
  const manifest = base + 'runs/' + run;
  const chunk = digest => base + 'chunks/' + digest;
  async function read(Key) {
    const object = await client.send(new GetObjectCommand({Bucket, Key}));
    return open(key, Key, Buffer.from(await object.Body.transformToByteArray()));
  }
  async function exists(Key) {
    try { await client.send(new HeadObjectCommand({Bucket, Key})); return true; }
    catch (e) { if (e.$metadata?.httpStatusCode === 404) return false; throw e; }
  }
  async function put(Key, data) {
    await client.send(new PutObjectCommand({Bucket, Key, Body: seal(key, Key, data), IfNoneMatch: '*', ServerSideEncryption: 'AES256'}));
  }
  return {
    run, completed: () => exists(manifest),
    async savePage(data) {
      const digest = hash(data);
      const path = chunk(digest);
      if (!await exists(path)) await put(path, data);
      return digest;
    },
    async page(digest) {
      const data = await read(chunk(digest));
      check(hash(data) === digest, 'Page checksum mismatch');
      return data.toString();
    },
    publish: info => put(manifest, JSON.stringify(info)),
    async load() { return JSON.parse((await read(manifest)).toString()); }
  };
}

// Explicit application tables only. Never export Strapi administrators, API keys,
// sessions, OAuth settings, migration history or server configuration.
const baseTables = new Set([
  'up_users','up_roles','up_permissions','files','upload_folders',
  'abouts','author_tps','blog_articles','blog_categories','celebration_email_deliveries',
  'celebration_purchases','collapsibles','currency_pricings','gift_categories','gift_products',
  'globals','group_contributions','happy_birthdays','news','newsletter_subscribers',
  'payment_webhook_events','play_games','pod_order_audits','pod_orders','product_widgets',
  'products','sub_verticals','time_passes','verticals',
  'components_shared_sliders','components_shared_rich_texts','components_shared_media','components_shared_seos','components_shared_quotes'
]);
function allowed(name) {
  return baseTables.has(name) || (/_((lnk)|(mph)|(cmps))$/.test(name) &&
    [...baseTables].some(base => name.startsWith(base + '_')));
}
async function inventory(query, schema) {
  const {rows} = await query('SELECT table_name, column_name, udt_name, is_nullable, character_maximum_length FROM information_schema.columns WHERE table_schema = $1 ORDER BY table_name,column_name', [schema]);
  const tables = new Map();
  for (const {table_name, ...column} of rows) {
    if (!tables.has(table_name)) tables.set(table_name, []);
    tables.get(table_name).push(column);
  }
  for (const name of baseTables) check(tables.has(name), 'Missing required table ' + name);
  const included = [...tables].filter(([name]) => allowed(name)).map(([name,columns]) => {
    check(columns.some(c => c.column_name === 'id' && ['int4','int8'].includes(c.udt_name)), 'Unsupported primary key on ' + name);
    return { name, columns };
  });
  return {included, excluded: [...tables.keys()].filter(n => !allowed(n))};
}

async function snapshot(query, store, schema, prefix, log) {
  const {included, excluded} = await inventory(query, schema);
  const info = {version:1, run:store.run, prefix, started:new Date().toISOString(), excluded, tables:included};
  await query("SET LOCAL TIME ZONE 'UTC'");
  for (const table of included) {
    table.pages = [];
    table.count = 0;
    let cursor = null;
    const name = id(schema) + '.' + id(table.name);
    while (true) {
      const page = await query('SELECT id::text AS cursor, row_to_json(t)::text AS data FROM ' + name +
        ' AS t WHERE ($1::bigint IS NULL OR id > $1::bigint) ORDER BY t.id LIMIT 500', [cursor]);
      if (!page.rows.length) break;
      const rows = page.rows;
      const digest = await store.savePage('[' + rows.map(r => r.data).join(',') + ']');
      cursor = rows.at(-1).cursor;
      table.pages.push({digest, count:rows.length, first:rows[0].cursor, last:cursor});
      table.count += rows.length;
      if (rows.length < 500) break;
    }
    log(table.name + ': ' + table.count);
  }
  return info;
}

async function exportCloud(strapi, env) {
  check(!env.RAILWAY_PROJECT_ID && ['pg','postgres','postgresql'].includes(strapi.db.connection.client.config.client), 'Source must be Cloud PostgreSQL');
  const prefix = env.AWS_ROOT_PATH;
  check(env.AWS_BUCKET === MEDIA && /^[a-zA-Z0-9_-]+$/.test(prefix || '') && prefix !== 'railway', 'Check source S3 prefix');
  const store = await archive(env);
  if (await store.completed()) return strapi.log.info('[snapshot] Already completed ' + store.run);
  const knex = strapi.db.connection;
  const result = await knex.transaction(async trx => {
    const connection = await trx.client.acquireConnection();
    const query = (text, values) => connection.query(text, values);
    return snapshot(query, store, strapi.db.connection.client.config.connection?.schema || env.DATABASE_SCHEMA || 'public', prefix, line => strapi.log.info('[snapshot] ' + line));
  }, { isolationLevel:'repeatable read', readOnly:true });
  await store.publish(result);
  strapi.log.info('[snapshot] Complete ' + store.run);
}

module.exports = {archive, allowed, check, exportCloud, failure, hash, id, inventory, open, seal, snapshot, MEDIA, REGION};
