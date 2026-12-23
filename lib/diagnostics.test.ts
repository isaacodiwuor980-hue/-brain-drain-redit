/** @vitest-environment happy-dom */
import { describe, expect, it } from "vitest";

import {
  collectDiagnostics,
  formatBytes,
  formatDiagnostics,
  readBuildVersion,
  type DiagnosticsReport,
} from "./diagnostics";

/**
 * Diagnostics must never invent a number. These tests drive the two failure paths
 * (the browser will not report storage, a store will not count) and check that the
 * report says so instead of printing zero.
 */

const report = (over: Partial<DiagnosticsReport> = {}): DiagnosticsReport => ({
  appVersion: "2026-12-17-local",
  environment: "production",
  generatedAt: "2026-12-17T10:00:00.000Z",
  storage: { usedBytes: 2048, quotaBytes: 5 * 1024 * 1024 },
  stores: [
    { name: "Brains", count: 3 },
    { name: "Posts", count: 0 },
  ],
  unavailable: [],
  ...over,
});

describe("collectDiagnostics", () => {
  it("reports storage and counts when the device provides them", async () => {
    const result = await collectDiagnostics({
      appVersion: "build-7",
      environment: "production",
      now: Date.UTC(2026, 11, 17, 10),
      estimate: async () => ({ usage: 1024, quota: 4096 }),
      counts: async () => [{ name: "Brains", count: 2 }],
    });

    expect(result).toMatchObject({
      appVersion: "build-7",
      environment: "production",
      generatedAt: "2026-12-17T10:00:00.000Z",
      storage: { usedBytes: 1024, quotaBytes: 4096 },
      stores: [{ name: "Brains", count: 2 }],
      unavailable: [],
    });
  });

  it("says storage is unreported when the browser has no estimate", async () => {
    const result = await collectDiagnostics({
      counts: async () => [],
    });
    expect(result.storage).toBeNull();
    expect(result.unavailable).toContain("This browser does not report storage usage.");
  });

  it("says so when the estimate throws or comes back incomplete", async () => {
    const threw = await collectDiagnostics({
      estimate: async () => {
        throw new Error("denied");
      },
    });
    expect(threw.unavailable).toContain("Storage usage could not be read.");

    const partial = await collectDiagnostics({ estimate: async () => ({ usage: 10 }) });
    expect(partial.storage).toBeNull();
    expect(partial.unavailable).toContain("This browser does not report storage usage.");
  });

  it("says so when a store cannot be counted, instead of reporting zero", async () => {
    const result = await collectDiagnostics({
      counts: async () => {
        throw new Error("indexeddb blocked");
      },
    });
    expect(result.stores).toEqual([]);
    expect(result.unavailable).toContain("Local record counts could not be read.");
  });
});

describe("formatting", () => {
  it("formats byte counts without pretending to know them", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(Number.NaN)).toBe("unknown");
    expect(formatBytes(-1)).toBe("unknown");
  });

  it("writes a plain-text report with the limitations included", () => {
    const text = formatDiagnostics(
      report({ unavailable: ["This browser does not report storage usage."] }),
    );
    expect(text).toContain("MindSpool diagnostics");
    expect(text).toContain("Build: 2026-12-17-local");
    expect(text).toContain("Brains: 3");
    expect(text).toContain("Not reported:");
    expect(text).toContain("Nothing here is uploaded");
  });

  it("marks storage as unreported rather than printing zero bytes", () => {
    const text = formatDiagnostics(report({ storage: null }));
    expect(text).toContain("Storage: not reported by this browser");
    expect(text).not.toContain("0 B");
  });

  it("says 'none recorded' when there are no stores to list", () => {
    expect(formatDiagnostics(report({ stores: [] }))).toContain("none recorded");
  });
});

describe("readBuildVersion", () => {
  it("reads the build tag the page declared", () => {
    const doc = document.implementation.createHTMLDocument("test");
    const meta = doc.createElement("meta");
    meta.setAttribute("name", "build-version");
    meta.setAttribute("content", " 2026-12-17-local ");
    doc.head.append(meta);
    expect(readBuildVersion(doc)).toBe("2026-12-17-local");
  });

  it("returns null when the page declares no build tag", () => {
    const doc = document.implementation.createHTMLDocument("test");
    expect(readBuildVersion(doc)).toBeNull();
    expect(readBuildVersion(undefined)).toBeNull();
  });
});
