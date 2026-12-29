import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildMigrationProvenanceReport } from "./migration-provenance-audit.mjs";

describe("offline migration provenance audit", () => {
  it("classifies active filenames, version/name drift, archive matches, ledger-only rows and duplicates", async () => {
    const report = await buildMigrationProvenanceReport(
      {
        project: "primary-fixture",
        migrations: [
          { version: "0001", name: "initial_schema" },
          { version: "9999", name: "search" },
          { version: "0003", name: "incorrect_name" },
          { version: "7777", name: "not_in_repository" },
          { version: "0001", name: "duplicate_version" },
        ],
      },
      { project: "staging-fixture", migrations: [] },
    );

    expect(report.mode).toBe("offline_active_migration_and_primary_archive_provenance_comparison");
    expect(report.warning).toContain("no migration was applied");
    expect(report.repository.fileCount).toBeGreaterThan(0);
    expect(report.repository.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.primaryHistoryArchive.referenceOnly).toBe(true);

    const primary = report.projects[0];
    expect(primary.counts).toMatchObject({
      exact_filename_match: 1,
      name_version_drift: 1,
      version_name_drift: 2,
      primary_history_archive_match: 0,
      ledger_only: 1,
    });
    expect(primary.duplicateLedgerVersions).toContain("0001");
    expect(primary.entries.map((entry: { status: string }) => entry.status)).toEqual([
      "exact_filename_match",
      "name_version_drift",
      "version_name_drift",
      "ledger_only",
      "version_name_drift",
    ]);
  });

  it("reconciles the captured primary and staging ledgers against active and archived source", async () => {
    const [primary, staging] = await Promise.all([
      readFile(new URL("../docs/audit-artifacts/supabase-primary-migrations-2026-12-22.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../docs/audit-artifacts/supabase-staging-migrations-2026-12-22.json", import.meta.url), "utf8").then(JSON.parse),
    ]);
    const report = await buildMigrationProvenanceReport(primary, staging);
    expect(report.repository.fileCount).toBe(100);
    expect(report.primaryHistoryArchive.fileCount).toBe(12);
    expect(report.projects[0].counts).toMatchObject({
      exact_filename_match: 7,
      version_name_drift: 0,
      name_version_drift: 17,
      primary_history_archive_match: 12,
      ledger_only: 1,
    });
    expect(report.projects[1].counts).toMatchObject({
      exact_filename_match: 0,
      version_name_drift: 0,
      name_version_drift: 22,
      primary_history_archive_match: 0,
      ledger_only: 61,
    });
    expect(report.projects[0].duplicateRepositoryVersions).toEqual([]);
    expect(report.projects[1].duplicateLedgerVersions).toEqual([]);
    expect(report.projects[0].archiveOnly).toEqual([]);
    expect(report.projects[0].provenanceResolution).toMatchObject({
      totalLedgerEntries: 37,
      resolvedCount: 37,
      unresolvedCount: 0,
      missingFromEnvironmentCount: 76,
    });
    expect(report.projects[1].provenanceResolution).toMatchObject({
      totalLedgerEntries: 83,
      resolvedCount: 83,
      unresolvedCount: 0,
      missingFromEnvironmentCount: 17,
    });
  });

  it("reconciles the post-upgrade 2026-12-29 primary and 2026-12-25 staging snapshots with zero unresolved records", async () => {
    const [pkg, primary20261229, staging20261225] = await Promise.all([
      readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../docs/audit-artifacts/supabase-primary-migrations-2026-12-29.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json", import.meta.url), "utf8").then(JSON.parse),
    ]);
    expect(pkg.scripts["audit:migration-provenance"]).toContain("docs/audit-artifacts/supabase-primary-migrations-2026-12-29.json");
    expect(pkg.scripts["audit:migration-provenance"]).toContain("docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json");
    const report = await buildMigrationProvenanceReport(primary20261229, staging20261225);
    expect(report.projects[0].duplicateLedgerVersions).toEqual([]);
    expect(report.projects[0].provenanceResolution).toMatchObject({
      totalLedgerEntries: 80,
      resolvedCount: 80,
      unresolvedCount: 0,
      missingFromEnvironmentCount: 39,
    });
    expect(
      report.projects[0].provenanceResolution.missingFromEnvironment.filter(
        (file: string) => /^2026/.test(file) || (/^00(3[9]|[456]\d)_/.test(file) && !/^004[45]_/.test(file)),
      ),
    ).toEqual([]);
    expect(report.projects[1].provenanceResolution).toMatchObject({
      totalLedgerEntries: 102,
      resolvedCount: 102,
      unresolvedCount: 0,
      missingFromEnvironmentCount: 2,
      missingFromEnvironment: [
        "20261228111211_mutual_match_candidates_v2.sql",
        "20261228111229_handshake_trust_limits_v1.sql",
      ],
    });
  });

  it("rejects malformed ledgers instead of silently reporting a partial comparison", async () => {
    await expect(
      buildMigrationProvenanceReport(
        { project: "malformed-primary", migrations: [{ version: "bad", name: "oops" }] },
        { project: "malformed-staging", migrations: [] },
      ),
    ).rejects.toThrow("invalid migration entry");
  });
});
