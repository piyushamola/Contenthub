'use strict';
const {load}=require('./from-backup.cjs');
const {planMedia,clientFor,copyOne}=require('./media.cjs');
const {check,hash,failure}=require('../../src/migration/snapshot');
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');

async function copy(dir,stamp,env) {
  const {store,info}=load(dir);
  check(stamp === 'copy-'+hash(JSON.stringify(info)).slice(0,16),'Confirm snapshot');
  check(env.RAILWAY_PROJECT_ID==='b60b706a-8e1e-4bec-91a8-c75f0b0471b1' && env.RAILWAY_SERVICE_NAME==='Contenthub' && env.RAILWAY_ENVIRONMENT_NAME==='production','Unexpected environment');
  const {assets}=await planMedia(info,store);
  const progress=dir+'/copied.ndjson';
  const previous=new Set(fs.existsSync(progress)?fs.readFileSync(progress,'utf8').trim().split('\n'):[]);
  const jobs=assets.filter(a=>!previous.has(hash(a.key)));
  const client=clientFor(env);
  let cursor=0,done=assets.length-jobs.length,failed=0,consecutive=0;
  console.log(new Date().toISOString(),'Starting',jobs.length,'remaining of',assets.length);
  async function worker(){
    while(cursor<jobs.length && consecutive<30){
      const job=jobs[cursor++];
      for(let i=0;i<4;i++){
        try{
          await copyOne(client,job,true);
          fs.appendFileSync(progress,hash(job.key)+'\n',{mode:0o600});
          done++;
          consecutive=0;
          if(done%250===0)console.log(new Date().toISOString(),done,'/',assets.length,'failed',failed);
          break;
        }catch(e){
          if(i===3 || e.name==='AccessDenied' || e.name==='NoSuchBucket'){
            failed++;consecutive++;
            if(failed<=12 || failed%100===0)console.error(hash(job.key).slice(0,16),failure(e),e.$metadata?.httpStatusCode||e.cause?.code||'');
            break;
          }
          await delay(500*2**i);
        }
      }
    }
  }
  // Start with one real object from each provider so permission errors are bounded.
  for(const sample of [jobs.find(j=>j.sourceKey),jobs.find(j=>!j.sourceKey)].filter(Boolean)){
    await copyOne(client,sample,true);
    console.log('First object ready:',sample.sourceKey?'S3':'Cloud');
  }
  await Promise.all(Array.from({length:20},worker));
  console.log(new Date().toISOString(),'Copied or reused',done,'of',assets.length,'failed',failed);
  check(done===assets.length,'Incomplete copy. Rerun with the same directory and fingerprint');
}
if(require.main===module)copy(process.argv[2],process.argv[3],process.env).catch(e=>{console.error(failure(e),e.$metadata?.httpStatusCode||e.cause?.code||'');process.exitCode=1;});
