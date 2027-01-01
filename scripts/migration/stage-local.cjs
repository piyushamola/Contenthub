'use strict';
// Run locally under Railway CLI with the linked Postgres environment.
// The database connection uses a private Unix socket forwarded over SSH.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {Client}=require('pg');
const {load}=require('./from-backup.cjs');
const {planMedia}=require('./media.cjs');
const {inspect,stage,stageName}=require('./database.cjs');
const {hash,check,failure}=require('../../src/migration/snapshot');

async function withDatabase(env,run){
  check(env.RAILWAY_PROJECT_ID==='b60b706a-8e1e-4bec-91a8-c75f0b0471b1' &&
    env.RAILWAY_ENVIRONMENT_NAME==='production' && env.RAILWAY_SERVICE_NAME==='Postgres' &&
    env.PGDATABASE && env.PGUSER && env.PGPASSWORD, 'Expected linked production Railway Postgres');
  const dir=fs.mkdtempSync('/private/tmp/contenthub-');
  const sock=dir+'/.s.PGSQL.5432';
  const host='d36a245b-4653-4683-8247-20628737c6d5@ssh.railway.com';
  const ssh=spawn('/usr/bin/ssh',['-NT','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes',
    '-i',path.join(os.homedir(),'.ssh/id_rsa_personal'),'-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=20',
    '-L',sock+':127.0.0.1:5432',host],{stdio:'inherit',env:{HOME:os.homedir(),SSH_AUTH_SOCK:env.SSH_AUTH_SOCK,PATH:'/usr/bin:/bin'}});
  const db=new Client({host:dir,port:5432,user:env.PGUSER,password:env.PGPASSWORD,database:env.PGDATABASE,
    application_name:'contenthub-json-stage',connectionTimeoutMillis:15000});
  try{
    for(let i=0;i<100 && ssh.exitCode===null && !fs.existsSync(sock);i++) await wait(200);
    check(fs.existsSync(sock),'Railway SSH tunnel unavailable');
    await db.connect();
    await run(db.query.bind(db));
  }finally{
    await db.end().catch(()=>{});
    ssh.kill();
    fs.rmSync(dir,{force:true,recursive:true});
  }
}
function staleKeys(info,store){
  function *rows(table){
    for(const page of info.tables.find(t=>t.name===table).pages) yield*JSON.parse(store.page(page.digest));
  }
  const files=new Set();
  for(const f of rows('files')) files.add(String(f.id));
  const keys=[];
  for(const row of rows('happy_birthdays')){
    for(const k of Object.keys(row.story_asset_metadata||{})) {
      if(!files.has(k)) keys.push(row.id+':'+k);
    }
  }
  return keys.sort();
}
async function main([dir,action],env){
  const {store,info}=load(dir);
  const stamp=hash(JSON.stringify(info)).slice(0,16);
  check(action==='plan'||action==='stage-'+stamp,'Choose plan or confirm stage-<fingerprint>');
  const {urls}=await planMedia(info,store);
  const existing=staleKeys(info,store);
  console.log('Source',stamp,'existing stale metadata entries',existing.length);
  await withDatabase(env, async query=>{
    const ordered=await inspect(query,info,'public');
    console.log('Matching tables',ordered.length,'staging schema',stageName(info));
    const active=await query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='idle in transaction' AND xact_start<now()-interval '5 minutes'");
    check(Number(active.rows[0].n)===0,'Long idle transaction detected');
    if(action==='plan')return;
    check((await query("SELECT pg_try_advisory_lock(hashtext('contenthub-migration')) AS ok")).rows[0].ok,'Migration busy');
    await stage(query,info,store,urls,'public',console.log,existing);
    console.log('Staged',info.tables.reduce((n,t)=>n+t.count,0),'rows. Public tables untouched.');
  });
}
module.exports={withDatabase,staleKeys};
if(require.main===module)main(process.argv.slice(2),process.env).catch(e=>{console.error(failure(e));process.exitCode=1;});
