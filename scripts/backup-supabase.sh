#!/usr/bin/env bash
# Encrypted PostgreSQL-only logical backup.
# This does NOT back up Supabase Storage object bytes, Edge Functions, project
# settings, secrets or prove that a restore works. Database/Auth schema objects
# are included only when visible to pg_dump; inspect the archive and verify them
# in an isolated restore. Project-level Auth settings require a separate export.
# Restore must be rehearsed separately in an isolated destination.
set -euo pipefail
umask 077

: "${SUPABASE_DB_URL:?SUPABASE_DB_URL is required}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT is required; unencrypted backups are disabled}"

command -v python3 >/dev/null 2>&1 || { echo "python3 is required" >&2; exit 1; }
command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump is required" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required" >&2; exit 1; }
command -v age >/dev/null 2>&1 || { echo "age is required for encrypted backups" >&2; exit 1; }

BACKUP_DIR="${BACKUP_DIR:-backups}"
mkdir -p -- "$BACKUP_DIR"
chmod 700 -- "$BACKUP_DIR"

TIMESTAMP="$(date -u +"%Y%m%dT%H%M%SZ")"
BACKUP_FILE="$BACKUP_DIR/brain-drain-postgres-$TIMESTAMP.dump.age"
TMP_DUMP="$(mktemp "${TMPDIR:-/tmp}/brain-drain-pg-XXXXXX.dump")"
TMP_ENCRYPTED="$(mktemp "${TMPDIR:-/tmp}/brain-drain-pg-XXXXXX.age")"
PGPASSFILE="$(mktemp "${TMPDIR:-/tmp}/brain-drain-pgpass-XXXXXX")"
rm -f -- "$TMP_ENCRYPTED"
chmod 600 "$TMP_DUMP" "$PGPASSFILE"

cleanup() {
  rm -f -- "$TMP_DUMP" "$TMP_ENCRYPTED" "$PGPASSFILE"
}
trap cleanup EXIT INT TERM

# Parse the connection URL without putting the password in pg_dump's argv.
# The password is written only to a mode-600 temporary .pgpass file.
mapfile -t PG_CONFIG < <(python3 - "$PGPASSFILE" <<'PY'
import os
import sys
from urllib.parse import unquote, urlsplit

parsed = urlsplit(os.environ["SUPABASE_DB_URL"])
if parsed.scheme not in ("postgres", "postgresql") or not parsed.hostname:
    raise SystemExit("SUPABASE_DB_URL must be a PostgreSQL URL")
if not parsed.username or parsed.password is None:
    raise SystemExit("SUPABASE_DB_URL must include a username and password")
database = unquote(parsed.path.lstrip("/"))
if not database:
    raise SystemExit("SUPABASE_DB_URL must include a database name")

host = parsed.hostname
port = str(parsed.port or 5432)
username = unquote(parsed.username)
password = unquote(parsed.password)
values = (host, port, database, username, password)
if any("\n" in value or "\r" in value or "\x00" in value for value in values):
    raise SystemExit("Invalid newline or NUL in database connection URL")

def pgpass_escape(value):
    return value.replace("\\", "\\\\").replace(":", "\\:")

with open(sys.argv[1], "w", encoding="utf-8") as passfile:
    passfile.write(":".join(pgpass_escape(value) for value in values) + "\n")
os.chmod(sys.argv[1], 0o600)
for value in values[:4]:
    print(value)
PY
)

if [[ "${#PG_CONFIG[@]}" -ne 4 ]]; then
  echo "Could not parse database connection settings" >&2
  exit 1
fi

export PGHOST="${PG_CONFIG[0]}"
export PGPORT="${PG_CONFIG[1]}"
export PGDATABASE="${PG_CONFIG[2]}"
export PGUSER="${PG_CONFIG[3]}"
export PGPASSFILE
export PGSSLMODE="${PGSSLMODE:-require}"
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"

echo "Creating PostgreSQL custom-format dump..."
pg_dump --format=custom --no-owner --no-acl --file="$TMP_DUMP"
test -s "$TMP_DUMP"

# Validate that pg_restore can read the archive before encryption.
pg_restore --list "$TMP_DUMP" >/dev/null

echo "Encrypting backup with age..."
age --recipient "$BACKUP_AGE_RECIPIENT" --output "$TMP_ENCRYPTED" "$TMP_DUMP"
test -s "$TMP_ENCRYPTED"
chmod 600 "$TMP_ENCRYPTED"

# Refuse to overwrite an existing timestamped backup.
if [[ -e "$BACKUP_FILE" ]]; then
  echo "Backup already exists; refusing to overwrite: $BACKUP_FILE" >&2
  exit 1
fi
mv -- "$TMP_ENCRYPTED" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"

SIZE="$(du -h "$BACKUP_FILE" | cut -f1)"
echo "Encrypted PostgreSQL backup created: $BACKUP_FILE ($SIZE)"
echo "No old backups were pruned. This archive does not include Storage object bytes, Edge Functions, project settings or secrets."
