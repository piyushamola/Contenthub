# Local encrypted JSON migration

This route is for a manual Strapi Cloud production download. It does not need an archive bucket or server exporter deployment. Never run the dump directly against Railway. It is a point-in-time source and does not include media binaries. Secure the original dump and the separate local key like database credentials.

## Extract

In Contenthub use Node 22. Create a unique private output directory per snapshot. The script creates the final directory itself.

```sh
mkdir -p -m 700 "$HOME/.contenthub-migration"
DIR="$HOME/.contenthub-migration/YOUR-NEW-RUN"
node scripts/migration/from-backup.cjs "$HOME/Downloads/strapi_db.sql.gz" "$DIR"
```

Only the selected public table data is read. The parser never sends SQL from the file to PostgreSQL. Each content type, link, component and upload table has 500-row encrypted JSON pages. The manifest is encrypted. Each page is authenticated when read. The key at `$DIR.key` is outside the run directory but on the same computer, so keep disk encryption and account protection enabled. Never upload both together. Reopen with `node scripts/migration/from-backup.cjs "$DIR"` and use the reported fingerprint.

## Media

Use only the linked Railway project and Node 22. This command copies public files to the railway prefix. Never start concurrent copies for the same directory. To resume a stopped worker use the original directory and fingerprint. Progress records refer to the current bucket state, so if objects have since been deleted, start a new run and recheck them.

```sh
STAMP=replace_with_printed_fingerprint
railway run --no-local -s Contenthub -e production -- node --use-system-ca scripts/migration/copy-local.cjs "$DIR" "copy-$STAMP"
wc -l "$DIR/copied.ndjson"
```

## Staging

The Mac's SSH agent must have the registered personal identity. The local script uses a private Unix socket and verifies the Railway host key. Run from a Mac terminal, outside the remote shell.

```sh
ssh-add -t 4h ~/.ssh/id_rsa_personal
railway run --no-local -s Postgres -e production -- node scripts/migration/stage-local.cjs "$DIR" plan
railway run --no-local -s Postgres -e production -- node scripts/migration/stage-local.cjs "$DIR" "stage-$STAMP"
```

The staged schema is isolated from the served tables. SQL statements come from the application only. Staging preserves existing Story metadata even if it references deleted media. It must reproduce the exact source set of missing Story references. Rerunning stage on the same snapshot skips committed pages. If the source is still accepting writes, create another snapshot under a new directory after freezing writes and repeat. Compare all listed counts, review the full media copy report, back up Railway and arrange a separate explicit cutover. The local staging command never replaces public tables or changes production traffic. The S3 archive commands in railway-migration.md apply only to S3 snapshots.

## Cloud timestamp repairs

Use the current database.cjs when staging the final snapshot. Staging fills
missing creation and update dates for the three known Google users from
published_at. The two known processed webhook events use published_at for
creation and processed_at for updates. These are inferred dates. Existing
dates take priority. Skipped pages still receive the repairs on resume.
Promotion stops if these records exist but still lack either timestamp.

The January 1 15:06 UTC Railway staging baseline and active tables received
the same repair. Keep comparing them normally before the next promotion.
The original Cloud archives remain unchanged. The disposable PostgreSQL
migration suite covers these rules under npm run test:integration:postgres.
