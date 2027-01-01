'use strict';

const {Client} = require('pg');
const {archive, check, failure, hash} = require('../../src/migration/snapshot');
const {apply, inspect, ref, stage, stageName, transaction, validate} = require('./database.cjs');
const {clientFor, media, planMedia} = require('./media.cjs');

function target(env) {
  check(env.RAILWAY_PROJECT_ID === 'b60b706a-8e1e-4bec-91a8-c75f0b0471b1' &&
    env.RAILWAY_ENVIRONMENT_NAME === 'production' && env.RAILWAY_SERVICE_NAME === 'Contenthub',
    'Run this inside the intended Railway Contenthub production SSH session');
  check(env.DATABASE_CLIENT === 'postgres' && env.DATABASE_URL &&
    new URL(env.DATABASE_URL).hostname === 'postgres.railway.internal' &&
    (!env.DATABASE_SCHEMA || env.DATABASE_SCHEMA === 'public'), 'Expected private Railway DATABASE_URL and public schema');
  check(env.CELEBRATION_EXPIRY_CRON_ENABLED === 'false' && env.DRAFT_REMINDERS_ENABLED === 'false', 'Disable destination cron and reminders');
  check(env.MIGRATION_EXPORT !== 'enabled', 'Destination cannot export');
  return env.DATABASE_URL;
}

async function main([action, confirmation], env) {
  check(['plan','media','stage','apply','verify','cleanup'].includes(action), 'Use plan, media, stage, apply, verify or cleanup');
  const db = new Client({connectionString:target(env), application_name:'contenthub-migration', connectionTimeoutMillis:15000});
  const store = await archive(env);
  const info = await store.load();
  check(info.run === store.run && info.version === 1 && /^[a-zA-Z0-9_-]+$/.test(info.prefix) && info.prefix !== 'railway', 'Invalid source manifest');
  const stamp = hash(JSON.stringify(info)).slice(0,16);
  const schema = 'public';
  const client = clientFor(env);
  await db.connect();
  const query = db.query.bind(db);
  try {
    check((await query("SELECT pg_try_advisory_lock(hashtext('contenthub-migration')) AS ok")).rows[0].ok, 'Another migration command is running');
    const ordered = await inspect(query,info,schema);
    console.log('Run',info.run,'snapshot UTC',info.started,'fingerprint',stamp);
    if (action === 'plan') {
      for (const t of info.tables) {
        const count = (await query('SELECT count(*) AS n FROM ' + ref(schema,t.name))).rows[0].n;
        console.log(t.name, 'source',t.count,'destination',count);
      }
      console.log('Excluded, review before proceeding:',info.excluded.join(', '));
      console.log('S3 source prefix', info.prefix, 'destination railway');
    }
    if (action === 'cleanup') {
      check(confirmation === 'discard-stage-' + stamp, 'Confirm with discard-stage-<fingerprint>');
      const name = stageName(info);
      await transaction(query, async () => {
        for (const table of [...ordered, 'completed_pages']) await query('DROP TABLE ' + ref(name,table));
        await query('DROP SCHEMA "' + name + '"');
      });
      return;
    }
    const {assets, urls} = await planMedia(info,store);
    console.log('Media objects', assets.length, 'legacy', assets.filter(a=>!a.sourceKey).length);
    if (action === 'plan') return;
    if (action === 'media') {
      check(confirmation === 'copy-' + stamp, 'Confirm with copy-<fingerprint>');
      return await media(client, assets, true);
    }
    if (action === 'stage') {
      await stage(query, info, store, urls, schema, console.log);
      return;
    }
    if (action === 'verify') {
      await validate(query,info,schema,true);
      return await media(client,assets,false);
    }
    check(confirmation === 'replace-' + stamp && env.MIGRATION_BACKUP_CONFIRMED === stamp &&
      env.MIGRATION_WRITES_FROZEN === stamp, 'Confirm exact snapshot, backup and write freeze per the runbook');
    check(info.tables.find(t=>t.name==='happy_birthdays').count > 0 && info.tables.find(t=>t.name==='up_users').count > 0, 'Empty source declined');
    await validate(query,info,schema,false);
    await media(client, assets, false);
    await apply(query,info,schema,ordered);
  } finally { await db.end(); }
}

if (require.main === module) {
  main(process.argv.slice(2),process.env).then(()=>console.log('Completed',process.argv[2])).catch(e=>{
    console.error(failure(e));
    process.exitCode = 1;
  });
}
module.exports = {target};
