#!/bin/bash
# One encrypted backup: database dump, uploaded files and a manifest with checksums, sealed to the age public key.
# The private key never reaches this container, so a stolen backup volume cannot be read.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT is required}"
: "${BACKUP_RETENTION_DAYS:?BACKUP_RETENTION_DAYS is required}"

ts=$(date -u +%Y%m%dT%H%M%SZ)
work=/work/$ts
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT

pg_dump --format=custom --dbname="$BACKUP_DATABASE_URL" --file="$work/db.dump"
# Staging holds half-written uploads; they are not part of any committed state.
# Uploads and blob collection add or remove whole files while tar reads, and a blob never changes in place, so exit 1
# (a file appeared, changed or vanished meanwhile) still archives every blob the dump refers to; the GC grace keeps those.
tar_status=0
tar -C /data/files --exclude=./.staging --warning=no-file-changed --warning=no-file-removed -cf "$work/files.tar" . || tar_status=$?
if [ "$tar_status" -gt 1 ]; then
  echo "tar failed with status $tar_status" >&2
  exit "$tar_status"
fi

migrations=$(psql "$BACKUP_DATABASE_URL" -At -c "select coalesce(json_agg(name order by name), '[]'::json) from kysely_migration")

jq -n \
  --arg createdAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg appVersion "${APP_VERSION:-dev}" \
  --argjson migrations "$migrations" \
  --arg dbSha "$(sha256sum "$work/db.dump" | cut -d' ' -f1)" \
  --arg filesSha "$(sha256sum "$work/files.tar" | cut -d' ' -f1)" \
  '{format: 1, createdAt: $createdAt, appVersion: $appVersion, migrations: $migrations, artifacts: {"db.dump": $dbSha, "files.tar": $filesSha}}' \
  > "$work/manifest.json"

final=/backups/archlin-$ts.tar.age
tar -C "$work" -cf - manifest.json db.dump files.tar | age -r "$BACKUP_AGE_RECIPIENT" > "$final.partial"
mv "$final.partial" "$final"

# The backup already exists, so failing to record it for the status page must not report the run as failed.
psql "$BACKUP_DATABASE_URL" -v ON_ERROR_STOP=1 -qc "insert into public.backup_runs (finished_at, size_bytes) values (now(), $(stat -c %s "$final"))" ||
  echo "backup written but its run could not be recorded" >&2

# Pruning only after a good backup exists, so a failing run never eats the older generations.
find /backups -name 'archlin-*.tar.age' -mtime +"$BACKUP_RETENTION_DAYS" -delete
rm -f /backups/*.partial

echo "$final"
