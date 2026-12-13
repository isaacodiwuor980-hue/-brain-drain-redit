#!/usr/bin/env bash
# Synthetic encrypted PostgreSQL backup/restore round-trip.
# Uses a disposable local database only; never points at a connected Supabase project.
set -euo pipefail
umask 077

: "${PG_TEST_URL:?PG_TEST_URL is required}"
for tool in age age-keygen pg_dump pg_restore psql; do
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool is required" >&2; exit 1; }
done

ROOT="$(mktemp -d "${TMPDIR:-/tmp}/brain-drain-restore-XXXXXX")"
BACKUP_DIR="$ROOT/backups"
IDENTITY="$ROOT/age-identity.txt"
RESTORE_DUMP="$ROOT/restore.dump"
RESTORE_DB="brain_drain_restore_acceptance"
RESTORE_URL="${PG_TEST_URL%/*}/$RESTORE_DB"
export PGSSLMODE="${PGSSLMODE:-disable}"

cleanup() {
  psql "$PG_TEST_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $RESTORE_DB" >/dev/null 2>&1 || true
  psql "$PG_TEST_URL" -v ON_ERROR_STOP=1 -c "DROP TABLE IF EXISTS public.backup_restore_acceptance" >/dev/null 2>&1 || true
  rm -rf -- "$ROOT"
}
trap cleanup EXIT INT TERM

mkdir -p "$BACKUP_DIR"
age-keygen -o "$IDENTITY" >/dev/null 2>&1
RECIPIENT="$(age-keygen -y "$IDENTITY")"

# The service is an isolated CI-only Postgres instance with synthetic content.
psql "$PG_TEST_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE public.backup_restore_acceptance (
  id integer PRIMARY KEY,
  payload text NOT NULL
);
INSERT INTO public.backup_restore_acceptance(id, payload)
VALUES (1, 'synthetic-restore-check');
SQL

BACKUP_DIR="$BACKUP_DIR" \
BACKUP_AGE_RECIPIENT="$RECIPIENT" \
SUPABASE_DB_URL="$PG_TEST_URL" \
PGSSLMODE="$PGSSLMODE" \
bash scripts/backup-supabase.sh

ARCHIVE="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.dump.age' -print -quit)"
test -n "$ARCHIVE"
test -s "$ARCHIVE"
age --decrypt --identity "$IDENTITY" --output "$RESTORE_DUMP" "$ARCHIVE"
test -s "$RESTORE_DUMP"
pg_restore --list "$RESTORE_DUMP" >/dev/null

psql "$PG_TEST_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE $RESTORE_DB" >/dev/null
pg_restore --exit-on-error --no-owner --no-acl --dbname="$RESTORE_URL" "$RESTORE_DUMP"
RESTORED="$(psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT payload FROM public.backup_restore_acceptance WHERE id = 1")"
[[ "$RESTORED" == "synthetic-restore-check" ]]

echo "Encrypted PostgreSQL backup and isolated restore round-trip passed."
