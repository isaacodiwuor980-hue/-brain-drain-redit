#!/usr/bin/env node
/**
 * Offline comparison of repository migration filenames against exported Supabase
 * migration ledgers. This tool never connects to a database and never executes
 * or repairs migrations. Ledger JSON format: { project?: string, migrations:
 * [{ version: string, name: string }] }.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");
const PRIMARY_HISTORY_DIR = path.join(ROOT, "supabase", "primary-history");

function validateLedger(input, label) {
  if (!input || !Array.isArray(input.migrations)) {
    throw new Error(`${label}: expected JSON object with a migrations array`);
  }
  const rows = input.migrations.map((row, index) => {
    if (
      !row ||
      typeof row.version !== "string" ||
      !/^\d{4,20}$/.test(row.version) ||
      typeof row.name !== "string" ||
      row.name.length === 0
    ) {
      throw new Error(`${label}: invalid migration entry at index ${index}`);
    }
    return { version: row.version, name: row.name };
  });
  return { project: typeof input.project === "string" ? input.project : label, migrations: rows };
}

async function readRepositoryMigrations() {
  const names = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
  const migrations = [];
  for (const filename of names) {
    const match = /^(\d{4,20})_(.+)\.sql$/.exec(filename);
    if (!match) {
      migrations.push({
        filename,
        version: null,
        name: null,
        sha256: null,
        issue: "unparseable_filename",
      });
      continue;
    }
    const sql = await readFile(path.join(MIGRATIONS_DIR, filename));
    migrations.push({
      filename,
      version: match[1],
      name: match[2],
      sha256: createHash("sha256").update(sql).digest("hex"),
      issue: null,
    });
  }
  return migrations;
}


async function readPrimaryHistoryArchive() {
  const names = (await readdir(PRIMARY_HISTORY_DIR)).filter((name) => name.endsWith(".sql")).sort();
  const files = [];
  for (const filename of names) {
    const match = /^(\\d{4,20})_(.+)\\.sql$/.exec(filename);
    if (!match) {
      files.push({ filename, version: null, name: null, sha256: null, issue: "unparseable_filename" });
      continue;
    }
    const sql = await readFile(path.join(PRIMARY_HISTORY_DIR, filename));
    files.push({
      filename,
      version: match[1],
      name: match[2],
      sha256: createHash("sha256").update(sql).digest("hex"),
      issue: null,
    });
  }
  return files;
}

function duplicateValues(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([value]) => value)
    .sort();
}


function compareLedger(repository, ledger, primaryHistoryArchive = []) {
  const localByVersion = new Map(
    repository.filter((row) => row.version).map((row) => [row.version, row]),
  );
  const localByName = new Map(repository.filter((row) => row.name).map((row) => [row.name, row]));
  const archiveByVersion = new Map(
    primaryHistoryArchive.filter((row) => row.version).map((row) => [row.version, row]),
  );
  const archiveByName = new Map(
    primaryHistoryArchive.filter((row) => row.name).map((row) => [row.name, row]),
  );
  const ledgerByVersion = new Map(ledger.migrations.map((row) => [row.version, row]));
  const ledgerByName = new Map(ledger.migrations.map((row) => [row.name, row]));

  const entries = ledger.migrations.map((row) => {
    const localVersion = localByVersion.get(row.version);
    if (localVersion) {
      return {
        ...row,
        status: localVersion.name === row.name ? "exact_filename_match" : "version_name_drift",
        repositoryFilename: localVersion.filename,
        repositorySha256: localVersion.sha256,
      };
    }
    const localName = localByName.get(row.name);
    if (localName) {
      return {
        ...row,
        status: "name_version_drift",
        repositoryFilename: localName.filename,
        repositoryVersion: localName.version,
        repositorySha256: localName.sha256,
      };
    }
    const archivedVersion = archiveByVersion.get(row.version);
    const archivedName = archiveByName.get(row.name);
    if (
      (archivedVersion && archivedVersion.name === row.name) ||
      (archivedName && archivedName.version === row.version)
    ) {
      const archived = archivedVersion ?? archivedName;
      return {
        ...row,
        status: "primary_history_archive_match",
        archiveFilename: archived.filename,
        archiveSha256: archived.sha256,
      };
    }
    return { ...row, status: "ledger_only", repositoryFilename: null, repositorySha256: null };
  });

  const repositoryOnly = repository
    .filter(
      (row) => row.version && !ledgerByVersion.has(row.version) && !ledgerByName.has(row.name),
    )
    .map((row) => ({
      version: row.version,
      name: row.name,
      filename: row.filename,
      sha256: row.sha256,
    }));
  const archiveOnly = primaryHistoryArchive
    .filter(
      (row) => row.version && !ledgerByVersion.has(row.version) && !ledgerByName.has(row.name),
    )
    .map((row) => ({
      version: row.version,
      name: row.name,
      filename: row.filename,
      sha256: row.sha256,
    }));
  const statuses = [
    "exact_filename_match",
    "version_name_drift",
    "name_version_drift",
    "primary_history_archive_match",
    "ledger_only",
  ];
  const counts = Object.fromEntries(
    statuses.map((status) => [status, entries.filter((row) => row.status === status).length]),
  );
  return {
    project: ledger.project,
    counts,
    duplicateLedgerVersions: duplicateValues(ledger.migrations, "version"),
    duplicateLedgerNames: duplicateValues(ledger.migrations, "name"),
    duplicateRepositoryVersions: duplicateValues(repository.filter((row) => row.version), "version"),
    duplicateRepositoryNames: duplicateValues(repository.filter((row) => row.name), "name"),
    duplicateArchiveVersions: duplicateValues(primaryHistoryArchive.filter((row) => row.version), "version"),
    repositoryOnly,
    archiveOnly,
    entries,
  };
}


export async function buildMigrationProvenanceReport(primary, staging) {
  const [repository, primaryHistoryArchive] = await Promise.all([
    readRepositoryMigrations(),
    readPrimaryHistoryArchive(),
  ]);
  const parsedPrimary = validateLedger(primary, "primary");
  const parsedStaging = validateLedger(staging, "staging");
  return {
    generatedAt: new Date().toISOString(),
    mode: "offline_active_migration_and_primary_archive_provenance_comparison",
    warning:
      "A filename or local SHA-256 is not proof that identical SQL ran remotely. The supplied ledgers are dated snapshots; no database was contacted and no migration was applied, repaired, or marked as applied.",
    repository: {
      migrationDirectory: "supabase/migrations",
      fileCount: repository.length,
      duplicateVersions: duplicateValues(repository.filter((row) => row.version), "version"),
      duplicateNames: duplicateValues(repository.filter((row) => row.name), "name"),
      unparseableFiles: repository
        .filter((row) => row.issue)
        .map(({ filename, issue }) => ({ filename, issue })),
      files: repository,
    },
    primaryHistoryArchive: {
      directory: "supabase/primary-history",
      referenceOnly: true,
      fileCount: primaryHistoryArchive.length,
      duplicateVersions: duplicateValues(primaryHistoryArchive.filter((row) => row.version), "version"),
      unparseableFiles: primaryHistoryArchive
        .filter((row) => row.issue)
        .map(({ filename, issue }) => ({ filename, issue })),
      files: primaryHistoryArchive,
    },
    projects: [
      compareLedger(repository, parsedPrimary, primaryHistoryArchive),
      compareLedger(repository, parsedStaging, primaryHistoryArchive),
    ],
  };
}

async function main() {
  const [primaryPath, stagingPath] = process.argv.slice(2);
  if (!primaryPath || !stagingPath || process.argv.length !== 4) {
    console.error(
      "Usage: node scripts/migration-provenance-audit.mjs <primary-ledger.json> <staging-ledger.json>",
    );
    console.error(
      'Each JSON input must contain {"project":"name","migrations":[{"version":"...","name":"..."}]}',
    );
    process.exitCode = 2;
    return;
  }
  const [primary, staging] = await Promise.all([
    readFile(path.resolve(primaryPath), "utf8").then(JSON.parse),
    readFile(path.resolve(stagingPath), "utf8").then(JSON.parse),
  ]);
  process.stdout.write(
    `${JSON.stringify(await buildMigrationProvenanceReport(primary, staging), null, 2)}\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Migration provenance audit failed");
    process.exitCode = 1;
  });
}
