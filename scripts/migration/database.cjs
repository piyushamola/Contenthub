'use strict';

const { check, hash, id, inventory } = require('../../src/migration/snapshot');
const { rewrite } = require('./media.cjs');

function orderTables(names, edges) {
  const remaining = new Set(names), ordered = [];
  for (const {child,parent} of edges) {
    check(!remaining.has(parent) || remaining.has(child), 'External dependency: ' + child + ' -> ' + parent);
  }
  while (remaining.size) {
    const next = [...remaining].find(n => !edges.some(e => e.child === n && e.parent !== n && remaining.has(e.parent)));
    check(next, 'Circular foreign key dependency');
    ordered.push(next);
    remaining.delete(next);
  }
  return ordered;
}

async function inspect(query, info, schema) {
  const { included } = await inventory(query, schema);
  const columns = tables => tables.map(({name,columns}) => ({name,columns})).sort((a,b)=>a.name.localeCompare(b.name));
  check(JSON.stringify(columns(included)) === JSON.stringify(columns(info.tables)), 'Schema mismatch. Compare both Strapi schemas before importing');
  const {rows} = await query(
    'SELECT c.relname AS child, p.relname AS parent FROM pg_constraint f ' +
    'JOIN pg_class c ON c.oid=f.conrelid JOIN pg_class p ON p.oid=f.confrelid ' +
    "WHERE f.contype='f' AND p.relnamespace=to_regnamespace($1)", [schema]);
  return orderTables(included.map(t=>t.name),rows);
}

async function transaction(query, run) {
  await query('BEGIN');
  try {
    await query("SET LOCAL TIME ZONE 'UTC'");
    const value = await run();
    await query('COMMIT');
    return value;
  } catch (e) {
    await query('ROLLBACK');
    throw e;
  }
}

function stageName(info) { return 'migration_' + hash(JSON.stringify(info)).slice(0,20); }
function ref(schema, name) { return id(schema) + '.' + id(name); }
// The interrupted Cloud transfers left these records without lifecycle timestamps.
// Never infer dates for unrelated records or overwrite dates later supplied by Cloud.
const timestampRepairs = {
  up_users: {
    ids: [59709, 60222, 60223],
    condition: "provider = 'google'",
    updated: 'published_at',
  },
  payment_webhook_events: {
    ids: [2804, 2805],
    condition: "status = 'processed' AND processed_at >= published_at",
    updated: 'processed_at',
  },
};

async function repairStagedDates(query, schema, name) {
  check(/^migration_[a-f0-9]{20}$/.test(schema), 'Expected isolated staging schema');
  const { ids, condition, updated } = timestampRepairs[name];
  await query('UPDATE ' + ref(schema, name) +
    ' SET created_at = COALESCE(created_at, published_at), updated_at = COALESCE(updated_at, ' + updated + ')' +
    ' WHERE id = ANY($1::int[]) AND (created_at IS NULL OR updated_at IS NULL)' +
    ' AND published_at IS NOT NULL AND ' + condition, [ids]);
}

async function stage(query, info, store, urls, schema, log, existing=[]) {
  const stage = stageName(info);
  await query('CREATE SCHEMA IF NOT EXISTS ' + id(stage));
  await query('REVOKE ALL ON SCHEMA ' + id(stage) + ' FROM PUBLIC');
  const progress = ref(stage,'completed_pages');
  await query('CREATE TABLE IF NOT EXISTS ' + progress + ' (name text, digest text, PRIMARY KEY(name,digest))');
  for (const table of info.tables) {
    const { name } = table;
    const dest = ref(stage,name);
    await transaction(query, async () => {
      await query('CREATE TABLE IF NOT EXISTS ' + dest + ' AS SELECT * FROM ' + ref(schema,name) + ' WITH NO DATA');
      await query('CREATE UNIQUE INDEX IF NOT EXISTS ' + id(name + '_pk') + ' ON ' + dest + '(id)');
    });
    for (const page of table.pages) {
      if ((await query('SELECT 1 FROM ' + progress + ' WHERE name=$1 AND digest=$2',[name,page.digest])).rowCount) continue;
      let data = await store.page(page.digest);
      if (!['payment_webhook_events','pod_order_audits','pod_orders','up_users'].includes(name)) data = rewrite(data,urls);
      const fields = table.columns.map(({column_name:field}) => {
        // Cloud administrator IDs and outstanding password-reset tokens are environment-specific.
        if (['created_by_id','updated_by_id'].includes(field) ||
            (name === 'up_users' && ['reset_password_token','confirmation_token'].includes(field))) return 'NULL';
        if (name === 'files') {
          if (field === 'provider') return "'aws-s3'";
          if (field === 'provider_metadata') return 'NULL';
        }
        return 'r.' + id(field);
      });
      await transaction(query, async () => {
        const result = await query('INSERT INTO ' + dest + '(' + table.columns.map(c=>id(c.column_name)).join(',') +
          ') SELECT ' + fields.join(',') + ' FROM jsonb_populate_recordset(NULL::' + dest + ', $1::jsonb) AS r', [data]);
        check(result.rowCount === page.count, 'Wrong page size on ' + name);
        await query('INSERT INTO ' + progress + ' VALUES ($1,$2)', [name,page.digest]);
      });
    }
    // Run after the page loop so a resumed snapshot receives the same repairs.
    if (Object.hasOwn(timestampRepairs, name)) await repairStagedDates(query, stage, name);
    log(name + ': ' + table.count);
  }
  await validate(query,info,schema,false,existing);
}

async function validate(query, info, schema, compare, existing=[]) {
  const stage = stageName(info);
  // Also protect promotions from previously staged, unrepaired snapshots.
  for (const [name, rule] of Object.entries(timestampRepairs)) {
    if (!info.tables.some(table => table.name === name)) continue;
    const missing = await query('SELECT 1 FROM ' + ref(stage,name) +
      ' WHERE id = ANY($1::int[]) AND (created_at IS NULL OR updated_at IS NULL) LIMIT 1', [rule.ids]);
    check(!missing.rowCount, 'Missing migration timestamps: ' + name);
  }
  for (const {name,count,pages} of info.tables) {
    const dest = ref(stage,name);
    const totals = await query('SELECT (SELECT count(*) FROM ' + dest + ') AS rows, (SELECT count(*) FROM ' +
      ref(stage,'completed_pages') + ' WHERE name=$1) AS pages', [name]);
    check(Number(totals.rows[0].rows) === count && Number(totals.rows[0].pages) === pages.length, 'Incomplete staging: ' + name);
    if (compare) {
      const diff = await query('SELECT 1 FROM ' + dest + ' a FULL JOIN ' + ref(schema,name) +
        ' b USING (id) WHERE to_jsonb(a) IS DISTINCT FROM to_jsonb(b) LIMIT 1');
      check(!diff.rowCount, 'Destination differs: ' + name);
    }
  }
  const fileCheck = await query('SELECT 1 FROM ' + ref(stage,'files') +
    " WHERE provider IS DISTINCT FROM 'aws-s3' OR url IS NULL OR url NOT LIKE 'https://my-moments-media.s3.ap-southeast-2.amazonaws.com/railway/%' LIMIT 1");
  check(!fileCheck.rowCount, 'Non-Railway file URLs remain');
  const stories = ref(stage,'happy_birthdays');
  const dangling = await query('SELECT h.id,k.file_id FROM ' + stories + " h CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(h.story_asset_metadata::jsonb)='object' THEN h.story_asset_metadata::jsonb ELSE '{}'::jsonb END) AS k(file_id) LEFT JOIN " +
    ref(stage,'files') + ' f ON f.id::text=k.file_id WHERE f.id IS NULL');
  const actual = dangling.rows.map(r=>r.id+':'+r.file_id).sort();
  check(JSON.stringify(actual)===JSON.stringify(existing),'Source and staged missing Story file references differ');
}

// All public-table changes and sequence restarts commit together. Never cascade
// into tables outside the inventory. The target must be quiescent during apply.
async function apply(query, info, schema, ordered, existing=[]) {
  const stage = stageName(info);
  await transaction(query, async () => {
    await query("SET LOCAL lock_timeout='5s'");
    await query('LOCK TABLE ' + ordered.map(n=>ref(schema,n)).join(',') + ' IN ACCESS EXCLUSIVE MODE');
    await validate(query,info,schema,false,existing);
    for (const name of [...ordered].reverse()) await query('DELETE FROM ' + ref(schema,name));
    for (const name of ordered) {
      const target = ref(schema,name);
      const fields = info.tables.find(t=>t.name===name).columns.map(c=>id(c.column_name)).join(',');
      await query('INSERT INTO ' + target + '(' + fields + ') SELECT ' + fields + ' FROM ' + ref(stage,name));
      const seq = (await query("SELECT n.nspname AS ns,c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=pg_get_serial_sequence($1,'id')::regclass",[target])).rows[0];
      if (seq) {
        check(seq.ns === schema, 'Unexpected sequence schema');
        const next = (await query('SELECT greatest(coalesce(max(id),0),0)::bigint + 1 AS n FROM ' + target)).rows[0].n;
        await query('ALTER SEQUENCE ' + ref(seq.ns,seq.name) + ' RESTART WITH ' + BigInt(next));
      }
    }
    await validate(query,info,schema,true,existing);
  });
}

module.exports = {repairStagedDates, apply, inspect, orderTables, ref, stage, stageName, transaction, validate};
