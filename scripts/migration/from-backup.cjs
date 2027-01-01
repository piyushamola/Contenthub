'use strict';

// Parse only the public COPY data blocks in a PostgreSQL plain-text dump.
// Never evaluate SQL, psql commands, functions or DDL from the input.
const fs = require('node:fs');
const path = require('node:path');
const {createGunzip} = require('node:zlib');
const {createInterface} = require('node:readline');
const {randomBytes} = require('node:crypto');
const {allowed,check,hash,id,open,seal,failure} = require('../../src/migration/snapshot');
const {planMedia} = require('./media.cjs');
const types = {integer:'int4',bigint:'int8','double precision':'float8',numeric:'numeric',
  'character varying':'varchar',boolean:'bool',jsonb:'jsonb',json:'json',text:'text',
  'timestamp without time zone':'timestamp'};
function column(line) {
  const match = line.trim().replace(/,$/,'').match(/^"?(\w+)"? (.+?)(?: DEFAULT .+?)?( NOT NULL)?$/);
  check(match,'Unsupported column');
  const [,column_name,kind,required] = match;
  id(column_name);
  const udt_name = types[kind.replace(/\([\d,]+\)/g,'')];
  check(udt_name,'Unsupported type for '+column_name);
  return {column_name,udt_name,is_nullable:required?'NO':'YES',character_maximum_length:udt_name==='varchar'?Number(kind.match(/\d+/)[0]):null};
}
function field(text,type) {
  if (text==='\\N') return 'null';
  const escaped = {b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v','\\':'\\'};
  const value=text.replace(/\\(.)/g,(_,ch)=>{
    check(Object.hasOwn(escaped,ch),'Unknown COPY escape');
    return escaped[ch];
  });
  if(type==='jsonb'||type==='json'){ JSON.parse(value); return value; }
  if(type==='bool'){ check(value==='t'||value==='f','Invalid bool');return value==='t'?'true':'false'; }
  if(['int4','int8','float8','numeric'].includes(type)){
    check(/^-?\d+(\.\d+)?([Ee][+-]?\d+)?$/.test(value),'Invalid number');
    return value;
  }
  return JSON.stringify(value);
}
function localStore(dir) {
  const root=path.resolve(dir);
  const locations=new Map();
  const key=fs.readFileSync(root+'.key');
  const read=name=>open(key,name,fs.readFileSync(path.join(root,name))).toString();
  const save=(name,body)=>fs.writeFileSync(path.join(root,name),seal(key,name,body),{mode:0o600,flag:'wx'});
  return {save,locations,load:()=>JSON.parse(read('manifest.json.enc')),page:digest=>{
    check(/^[a-f0-9]{64}$/.test(digest),'Invalid digest');
    const file=locations.get(digest);
    check(file && /^[a-z0-9_]+\/[0-9]+\.json\.enc$/.test(file),'Bad page path');
    const page=read(file);
    check(hash(page)===digest,'Snapshot page mismatch');
    return page;
  }};
}
function load(dir) {
  const store=localStore(dir), info=store.load();
  for(const table of info.tables) for(const p of table.pages) store.locations.set(p.digest,p.file);
  return {store,info};
}
async function convert(input,dir) {
  process.umask(0o077);
  fs.mkdirSync(dir,{mode:0o700});
  fs.writeFileSync(dir+'.key',randomBytes(32),{flag:'wx',mode:0o600});
  const store=localStore(dir);
  const info={version:1,run:path.basename(dir),prefix:'strapi-cloud',started:fs.statSync(input).mtime.toISOString(),tables:[],excluded:[]};
  const source=fs.createReadStream(input);
  const stream=input.endsWith('.gz')?source.pipe(createGunzip()):source;
  if (source!==stream) source.on('error',error=>stream.destroy(error));
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  const tables=new Map();
  let definition,table,cols,rows=[],complete=false;
  function flush() {
    if(!rows.length)return;
    const body='['+rows.join(',')+']';
    const file=table.name+'/'+table.pages.length+'.json.enc';
    store.save(file,body);
    table.pages.push({digest:hash(body),count:rows.length,file});
    table.count+=rows.length;
    rows=[];
  }
  for await (const line of lines){
    if(table) {
      if(line==='\\.') { flush();info.tables.push(table);table=null;continue; }
      const values=line.split('\t');
      check(values.length===cols.length,'Column count mismatch in '+table.name);
      rows.push('{'+cols.map((c,i)=>JSON.stringify(c.column_name)+':'+field(values[i],c.udt_name)).join(',')+'}');
      if(rows.length>=500)flush();
      continue;
    }
    if(definition){
      if(line.startsWith(');')) definition=null;
      else definition.columns.push(column(line));
      continue;
    }
    const create=line.match(/^CREATE TABLE public\.(\w+) \($/);
    if(create && allowed(create[1])){
      id(create[1]);
      definition={name:create[1],columns:[],pages:[],count:0};
      tables.set(create[1],definition);
    }
    const copy=line.match(/^COPY public\.(\w+) \(([^)]+)\) FROM stdin;$/);
    if(copy) {
      if(!allowed(copy[1])){info.excluded.push(copy[1]);continue;}
      table=tables.get(copy[1]);
      check(table && !info.tables.includes(table),'Invalid COPY table '+copy[1]);
      cols=copy[2].split(', ').map(name=>table.columns.find(c=>c.column_name===name.replaceAll('"','')));
      check(cols.every(Boolean) && new Set(cols).size===table.columns.length,'Unexpected COPY layout');
      table.columns.sort((a,b)=>a.column_name<b.column_name?-1:a.column_name>b.column_name?1:0);
      fs.mkdirSync(path.join(dir,table.name),{mode:0o700});
    }
    if(line==='-- PostgreSQL database dump complete')complete=true;
  }
  check(complete && !table && !definition && tables.size===info.tables.length,'Incomplete export');
  for(const name of ['files','happy_birthdays','up_users','files_related_mph'])check(tables.get(name)?.count,'Missing '+name);
  store.save('manifest.json.enc',JSON.stringify(info));
  console.log('Encrypted JSON tables',info.tables.length,'rows',info.tables.reduce((n,t)=>n+t.count,0));
}
async function report(dir){
  const {store,info}=load(dir);
  const {assets}=await planMedia(info,store);
  console.log('Run',info.run,'fingerprint',hash(JSON.stringify(info)).slice(0,16));
  for(const t of info.tables) if(['files','up_users','happy_birthdays','celebration_purchases','files_related_mph'].includes(t.name))console.log(t.name,t.count);
  console.log('Media',assets.length,'S3',assets.filter(a=>a.sourceKey).length);
}
module.exports={column,field,load,convert};
if(require.main===module){
  const [input,dir]=process.argv.slice(2);
  (async()=>{ if(dir)await convert(input,dir); await report(dir||input); })().catch(e=>{console.error(failure(e));process.exitCode=1;});
}
