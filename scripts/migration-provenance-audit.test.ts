import { describe, expect, it } from "vitest";
import { buildMigrationProvenanceReport } from "./migration-provenance-audit.mjs";

describe("offline migration provenance audit", () => {
  it("classifies filename matches, version/name drift, ledger-only rows and duplicates", async () => {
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

    expect(report.mode).toBe("offline_filename_and_source_hash_comparison");
    expect(report.warning).toContain("No database was contacted");
    expect(report.repository.fileCount).toBeGreaterThan(0);
    expect(report.repository.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    const primary = report.projects[0];
    expect(primary.counts).toMatchObject({
      exact_filename_match: 1,
      name_version_drift: 1,
      version_name_drift: 2,
      ledger_only: 1,
    });
    expect(primary.duplicateLedgerVersions).toContain("0001");
    expect(primary.entries.map((entry) => entry.status)).toEqual([
      "exact_filename_match",
      "name_version_drift",
      "version_name_drift",
      "ledger_only",
      "version_name_drift",
    ]);
  });

  it("rejects malformed ledgers instead of silently reporting a partial comparison", async () => {
    await expect(
      buildMigrationProvenanceReport(
        { migrations: [{ version: "bad", name: "oops" }] },
        { migrations: [] },
      ),
    ).rejects.toThrow("invalid migration entry");
  });
});
