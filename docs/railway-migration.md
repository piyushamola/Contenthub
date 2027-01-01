# Contenthub migration from Strapi Cloud to Railway

For a downloaded Cloud SQL backup, follow [Local encrypted JSON migration](local-json-migration.md) instead.

The normal app does nothing unless the export flag is set. There is no HTTP endpoint, shell access to Cloud, or long-lived connection between deployments. Keep Strapi Cloud live until cutover. Stop the old transfer and confirm its PostgreSQL transaction is gone before starting. Do not wipe either database.

## 1. Prepare

- Use Node 22 and deploy the same Contenthub commit to both services. Keep Railway isolated from user traffic. Do not point Next.js at it yet. Leave scheduled jobs disabled there. Confirm the correct S3 prefixes and the private Postgres URL.
- Run the isolated tests before using production data. The focused commands are `node scripts/run-check.cjs unit migration` and `npm run test:integration:postgres`. The PostgreSQL runner requires local PostgreSQL tools. Rehearse the full workflow with disposable data and AWS permissions before replacing production data.
- Create a new **private** S3 bucket in Sydney with all four Block Public Access options enabled. Use a short lifecycle for all objects and noncurrent versions, longer than the migration. Never use my-moments-media for the database. Plan for password hashes, customer data, payment records and order information. Restrict access and remove snapshots when recovery is no longer needed.
- Use separate temporary IAM credentials for source and destination. For the private bucket grant both principals s3:GetBucketPublicAccessBlock and s3:ListBucket on the bucket, and s3:GetObject on its contenthub/v1/* keys. Only the source needs s3:PutObject there. Neither needs to delete objects. The existing Railway media principal separately needs s3:GetObject on both media prefixes, s3:ListBucket for missing-key detection and s3:PutObject and s3:PutObjectAcl on railway/* only. Match the existing AWS provider's public-read policy for shareable media. Do not grant public access to the snapshot bucket.
- Generate a new secret locally with `openssl rand -hex 32`. Store the output in a secret manager. Do not put it in git, screenshots or shell history.

Set these **server-side** variables on both services. Use separate access keys but the same bucket, encryption key and run name.

```dotenv
MIGRATION_BUCKET=your-private-bucket
MIGRATION_RUN=rehearsal-001
MIGRATION_KEY=<64 hex digits>
MIGRATION_ACCESS_KEY_ID=<private bucket access key ID>
MIGRATION_SECRET_ACCESS_KEY=<private bucket secret>
```

Strapi Cloud only, add `MIGRATION_EXPORT=enabled`. Use the existing source AWS_ROOT_PATH, which must differ from railway. Each startup checks for a completed manifest before reading. After completion remove the flag. Do not set it on Railway.

Railway requires DATABASE_CLIENT=postgres, the Postgres private DATABASE_URL, AWS_ROOT_PATH=railway, CELEBRATION_EXPIRY_CRON_ENABLED=false and DRAFT_REMINDERS_ENABLED=false. Keep the existing public URL and S3 settings. Destination commands are pinned to the existing production Contenthub service and private database host. The snapshot credentials must be available throughout verification and cleanup.

## 2. Export and inspect

Watch Cloud runtime logs for `[snapshot] Complete rehearsal-001`. The exporter reads one read-only repeatable-read transaction from PostgreSQL, in pages of 500 by primary key. It stores gzip-compressed, AES-256-GCM encrypted pages. A manifest commits a complete snapshot. On interruption restart the Cloud process with the same run name. This opens a fresh consistent snapshot, scans again and reuses unchanged pages. Never remove pages while any manifest uses them. The source read temporarily holds a database connection and can delay vacuum. Monitor storage, CPU and logs.

On the Mac from Contenthub run

```sh
railway ssh --service Contenthub --environment production --session migration-v2 -i ~/.ssh/id_rsa_personal
```

Inside the Railway shell run

```sh
cd /app
export PATH="/mise/installs/node/22.24.0/bin:$PATH"
node -v
node scripts/migration/run.cjs plan
```

If that Node path changed, use the installed Node 22 bin directory. Plan makes no persistent changes. Check the printed source date, record counts, tables excluded from the snapshot, media count and both prefixes. Verify that every expected relation, component and plugin table is included. Stop on unexpected exclusions, missing users, or a mismatched schema. The plan prints a 16-character fingerprint. Use that value below.

Admin users, Strapi server settings, API/transfer tokens, login sessions and OAuth client settings stay on Railway. Cloud administrator attribution and outstanding password reset and signup confirmation tokens are cleared on imported rows. Reissue pending confirmation links. Keep Railway-specific Google OAuth, API tokens, webhook routing and auth secrets configured independently. Audit custom SQL tables and raw IDs such as POD administrator actor IDs before cutover.

## 3. Copy and stage without replacing public rows

```sh
STAMP=replace_with_printed_fingerprint
node scripts/migration/run.cjs media copy-$STAMP
node scripts/migration/run.cjs stage
```

Media writes new public-read objects under railway/ in my-moments-media. The database archive is separate. This uses conditional S3 copies for originals and sizes already on S3. Trusted legacy Cloud URLs are downloaded with no redirects and uploaded with SHA-256, up to 128 MiB per file. Only images, audio, video and PDFs with safe paths are supported. Review any unexpected paths or types. The destination prefix must be reserved for this migration. Existing files without matching migration metadata are never overwritten. The printed asset identifier is the first 16 hex characters of SHA-256 of the destination key. Rerun media after correcting failures. The script checks object metadata and size, not a full independent download of each destination object.

Staging writes a separate private PostgreSQL schema named migration_<hash> with typed rows and page checkpoints. It needs additional storage. Check free space before and during staging and apply, including WAL and indexes. A resumed stage skips committed pages. If transformation code changes, discard the old stage and rebuild. Known Media Library URLs and formats are rewritten. Untracked URLs, hardcoded Next.js video references and immutable webhook/order payloads need separate review. Keep legacy storage available. The script does not purge old S3 objects, including orphaned media from a rehearsal. Reconcile those under the retention policy.

## 4. Final synchronization and cutover

The two-hour creation pause alone is insufficient. Confirm it is still active. Stop writes to **both** apps including admin edits, signups, guest wishes, uploads, jobs, payments, fulfillment and retries. Pause producers or queue external events for idempotent replay. Wait for existing work to finish. Do not acknowledge webhooks that have not been saved. Keep the source frozen until the switch or abort the cutover.

Use a fresh MIGRATION_RUN such as final-001 on both sides and enable the source export for that run. Repeat plan, media and stage with the new fingerprint. This is a full consistent reconciliation including deletions and link changes. Unchanged encrypted pages and verified media are reused. The database is restaged in full. It is not a live change stream. Budget the window based on the rehearsal. Never apply yesterday's snapshot after new activity.

Take a recoverable Railway database backup and confirm a restore path. Keep the original Cloud service and media. Verify the snapshot is current and review every table in the plan. The next command **replaces the listed Railway table contents**, including users, permissions and payments, in a single transaction. It blocks other writers, retains foreign keys and checks the staged rows against the result before committing. Interrupting the client after commit can leave the outcome unclear. Use verify before any retry.

Only after those confirmations run

```sh
MIGRATION_BACKUP_CONFIRMED=$STAMP MIGRATION_WRITES_FROZEN=$STAMP node scripts/migration/run.cjs apply replace-$STAMP
node scripts/migration/run.cjs verify
```

Verify compares the target with staging before traffic resumes. Check the original source counts, sample draft and published slugs, existing email/password and Google accounts, permissions, ownership, Story and Firefly assets, legacy media sizes, purchase access, webhook deduplication, expiry and delivery history. Never replay real payments for testing. Review any startup seed or permission changes after restarting the service. Keep Cloud cron disabled and enable jobs on Railway only after cutover. Switch Next.js and provider callbacks, replay queued events once and monitor logs. Before new writes, rollback can route traffic back to Cloud. After new writes, reconcile those changes first.

## 5. Cleanup

After acceptance and backup, select each old MIGRATION_RUN and use its fingerprint to remove only its staging schema. This discards staging and checkpoints permanently. It never removes public tables, source records or S3 objects.

```sh
node scripts/migration/run.cjs cleanup discard-stage-$STAMP
```

Remove all MIGRATION_* variables from both services and revoke temporary IAM credentials. Expire encrypted objects and their versions according to the approved retention window. Retain backups and the decryption key only as long as required. Keep legacy media serving until all consumers have moved.
