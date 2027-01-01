'use strict';

const { S3Client, HeadObjectCommand, PutObjectCommand, CopyObjectCommand } = require('@aws-sdk/client-s3');
const { setTimeout: delay } = require('node:timers/promises');
const { check, hash, MEDIA, REGION } = require('../../src/migration/snapshot');
const host = MEDIA + '.s3.' + REGION + '.amazonaws.com';
const legacy = new Set(['effortless-belief-e4074a36c5.media.strapiapp.com','effortless-belief-e4074a36c5.strapiapp.com']);

function asset(file, prefix) {
  const originalPart = (file.path ? file.path + '/' : '') + file.hash + (file.ext || '');
  const part = file.ext === '.svg+xml' ? originalPart.replace(/\.svg\+xml$/,'.svgxml') : originalPart;
  check(file.hash && /^[a-zA-Z0-9_./-]+$/.test(part) && !part.split('/').some(v => !v || v === '.' || v === '..'), 'Unsafe media key');
  check(/^(image|video|audio)\/[a-z0-9+.-]+$|^application\/pdf$/i.test(file.mime), 'Unexpected media MIME type');
  const url = new URL(file.url, 'https://effortless-belief-e4074a36c5.strapiapp.com');
  check(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash, 'Unsafe media URL');
  const path = decodeURIComponent(url.pathname.slice(1));
  const fromS3 = [host, MEDIA + '.s3.amazonaws.com'].includes(url.hostname);
  if (fromS3) {
    check(prefix !== 'railway' && path === prefix + '/' + originalPart, 'Unexpected source S3 path');
  } else {
    check(legacy.has(url.hostname) && (path === originalPart || path === 'uploads/' + originalPart), 'Unexpected legacy media path');
  }
  const key = 'railway/' + part;
  return {url: url.href, sourceKey: fromS3 ? path : null, key, target:'https://' + host + '/' + key, mime:file.mime, bytes:file.sizeInBytes};
}

async function planMedia(info, store) {
  const assets = new Map(), urls = new Map();
  for (const page of info.tables.find(t => t.name === 'files').pages) {
    for (const file of JSON.parse(await store.page(page.digest))) {
      for (const item of [file, ...Object.values(file.formats || {})]) {
        const job = asset(item, info.prefix);
        const previous = assets.get(job.key);
        check(!previous || previous.url === job.url, 'Conflicting files for media id ' + file.id);
        assets.set(job.key, job);
        urls.set(item.url, job.target);
      }
    }
  }
  return {assets:[...assets.values()], urls};
}

function rewrite(text, urls) {
  // Work on the serialized page to avoid rounding bigint/numeric values.
  return text.replace(/(?:https:\/\/[a-zA-Z0-9.-]+\/|\/uploads\/)[a-zA-Z0-9_./%+-]+/g, value => urls.get(value) || value);
}

function clientFor(env) {
  check(env.AWS_BUCKET === MEDIA && env.AWS_ROOT_PATH === 'railway' && env.AWS_REGION === REGION, 'Unexpected target media configuration');
  check(env.AWS_ACCESS_KEY_ID && env.AWS_ACCESS_SECRET, 'Target media credentials missing');
  return new S3Client({region: REGION, maxAttempts: 5, credentials:{
    accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_ACCESS_SECRET
  }});
}

async function head(client, key) {
  try { return await client.send(new HeadObjectCommand({Bucket:MEDIA, Key:key})); }
  catch (error) { if (error.$metadata?.httpStatusCode === 404) return null; throw error; }
}
async function copyOne(client, job, write) {
  const existing = await head(client, job.key);
  const source = job.sourceKey ? await head(client, job.sourceKey) : null;
  if (job.sourceKey) check(source?.ETag, 'Source S3 object missing');
  const fingerprint = hash(JSON.stringify([job.url, source?.ETag, job.bytes, job.mime]));
  const valid = object => object?.Metadata?.migration === fingerprint && object.ContentLength > 0 &&
    object.ContentLength === Number(object.Metadata.bytes) && (!source || source.ContentLength === object.ContentLength);
  if (existing) {
    check(valid(existing), 'Unverified or conflicting destination object, refusing overwrite');
    return;
  }
  check(write, 'Missing target media, run media first');
  const common = {Bucket:MEDIA, Key:job.key, ContentType:job.mime, ACL:'public-read', IfNoneMatch:'*'};
  if (source) {
    await client.send(new CopyObjectCommand({...common, CopySource:MEDIA + '/' + job.sourceKey,
      CopySourceIfMatch:source.ETag, MetadataDirective:'REPLACE', ChecksumAlgorithm:'SHA256',
      Metadata:{migration:fingerprint, bytes:String(source.ContentLength)}}));
  } else {
    const response = await fetch(job.url, {redirect:'error', signal:AbortSignal.timeout(120000)});
    check(response.ok && response.body && !response.headers.get('content-type')?.startsWith('text/'), 'Legacy download failed HTTP ' + response.status);
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      check(size <= 128 * 1024 * 1024, 'Legacy asset over 128 MiB, review separately');
      parts.push(part);
    }
    check(size > 0 && (!job.bytes || Number(job.bytes) === size), 'Legacy asset size mismatch');
    const Body = Buffer.concat(parts);
    await client.send(new PutObjectCommand({...common, Body,
      ChecksumSHA256:Buffer.from(hash(Body),'hex').toString('base64'),
      Metadata:{migration:fingerprint, bytes:String(size)}}));
  }
  check(valid(await head(client,job.key)), 'Media verification failed');
}

async function media(client, assets, write) {
  let done = 0, cursor = 0;
  const failures = [];
  async function worker() {
    while (cursor < assets.length) {
      const job = assets[cursor++];
      for (let i=0;i<3;i++) {
        try { await copyOne(client,job,write); break; }
        catch (e) {
          if (i === 2) {
            failures.push(job.key);
            console.error('Asset', hash(job.key).slice(0,16), require('../../src/migration/snapshot').failure(e));
          } else await delay(500 * 2 ** i);
        }
      }
      if (++done % 100 === 0) console.log('Media checked',done,'/',assets.length);
    }
  }
  await Promise.all(Array.from({length: 8},worker));
  check(!failures.length, failures.length + ' media failures, rerun after fixing. No DB changes applied.');
}
module.exports = { asset, clientFor, copyOne, media, planMedia, rewrite };
