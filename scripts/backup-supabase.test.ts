import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = path.resolve("scripts/backup-supabase.sh");

describe("encrypted PostgreSQL backup script", () => {
  it("keeps credentials out of pg_dump argv, encrypts output, and never prunes old archives", () => {
    const root = mkdtempSync(path.join(tmpdir(), "brain-drain-backup-test-"));
    const bin = path.join(root, "bin");
    const temp = path.join(root, "tmp");
    const backupDir = path.join(root, "backups");
    mkdirSync(bin);
    mkdirSync(temp);
    mkdirSync(backupDir);
    const argsFile = path.join(root, "pg-dump-args.txt");
    const passFileFile = path.join(root, "pgpass-path.txt");
    const oldBackup = path.join(backupDir, "brain-drain-postgres-old.dump.age");
    writeFileSync(oldBackup, "older encrypted backup");

    writeFileSync(path.join(bin, "pg_dump"), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$@" > "$BACKUP_TEST_ARGS"
printf '%s' "$PGPASSFILE" > "$BACKUP_TEST_PASSFILE"
[[ "$PGSSLMODE" == "require" ]]
[[ "$(stat -c '%a' "$PGPASSFILE")" == "600" ]]
grep -F 'db.example.test:5432:postgres:postgres:p@ss\\:word' "$PGPASSFILE" >/dev/null
for arg in "$@"; do
  case "$arg" in --file=*) output="\${arg#--file=}" ;; esac
done
printf 'fake-postgres-custom-archive' > "$output"
`);
    writeFileSync(path.join(bin, "pg_restore"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == "--list" && -s "$2" ]]
`);
    writeFileSync(path.join(bin, "age"), `#!/usr/bin/env bash
set -euo pipefail
output=""
input=""
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --recipient) shift; [[ "$1" == "age1testrecipient" ]] ;;
    --output) shift; output="$1" ;;
    *) input="$1" ;;
  esac
  shift
done
[[ -n "$output" && -s "$input" ]]
printf 'AGE-ENCRYPTED\\n' > "$output"
cat "$input" >> "$output"
`);
    for (const name of ["pg_dump", "pg_restore", "age"]) chmodSync(path.join(bin, name), 0o755);

    const result = spawnSync("bash", [scriptPath], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        TMPDIR: temp,
        BACKUP_DIR: backupDir,
        BACKUP_AGE_RECIPIENT: "age1testrecipient",
        SUPABASE_DB_URL: "postgresql://postgres:p%40ss%3Aword@db.example.test:5432/postgres",
        BACKUP_TEST_ARGS: argsFile,
        BACKUP_TEST_PASSFILE: passFileFile,
      },
    });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    const args = readFileSync(argsFile, "utf8");
    expect(args).not.toContain("SUPABASE_DB_URL");
    expect(args).not.toContain("p@ss");
    const passFile = readFileSync(passFileFile, "utf8");
    expect(existsSync(passFile)).toBe(false);

    const backups = readdirSync(backupDir).filter((name) => name.endsWith(".dump.age"));
    expect(backups).toHaveLength(2);
    expect(existsSync(oldBackup)).toBe(true);
    const created = backups.find((name) => name !== path.basename(oldBackup))!;
    const createdPath = path.join(backupDir, created);
    expect(readFileSync(createdPath, "utf8").startsWith("AGE-ENCRYPTED")).toBe(true);
    expect(statSync(createdPath).mode & 0o777).toBe(0o600);
  });

  it("refuses to create an unencrypted backup when no age recipient is configured", () => {
    const root = mkdtempSync(path.join(tmpdir(), "brain-drain-backup-no-key-"));
    const result = spawnSync("bash", [scriptPath], {
      encoding: "utf8",
      env: {
        ...process.env,
        BACKUP_DIR: path.join(root, "backups"),
        SUPABASE_DB_URL: "postgresql://postgres:password@db.example.test:5432/postgres",
        BACKUP_AGE_RECIPIENT: "",
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("BACKUP_AGE_RECIPIENT is required");
    expect(existsSync(path.join(root, "backups"))).toBe(false);
  });
});
