/**
 * Device diagnostics for Settings → Advanced.
 *
 * The rule here is the same one that governs the rest of the app: show what is
 * actually true, and say so when something cannot be read. Nothing is uploaded,
 * nothing is inferred, and a store that fails to count is reported as unavailable
 * rather than shown as zero.
 */

export interface DiagnosticsStorage {
  usedBytes: number;
  quotaBytes: number;
}

export interface DiagnosticsStore {
  name: string;
  count: number;
}

export interface DiagnosticsReport {
  appVersion: string | null;
  environment: string;
  generatedAt: string;
  storage: DiagnosticsStorage | null;
  stores: DiagnosticsStore[];
  /** Plain reasons for anything this device could not report. */
  unavailable: string[];
}

export interface DiagnosticsSources {
  appVersion?: string | null;
  environment?: string;
  now?: number;
  estimate?: () => Promise<{ usage?: number; quota?: number } | null>;
  counts?: () => Promise<DiagnosticsStore[]>;
}

function defaultEnvironment(): string {
  const env = (import.meta as ImportMeta & { env?: { MODE?: string } }).env;
  return env?.MODE ?? "unknown";
}

export async function collectDiagnostics(
  sources: DiagnosticsSources = {},
): Promise<DiagnosticsReport> {
  const unavailable: string[] = [];

  let storage: DiagnosticsStorage | null = null;
  if (!sources.estimate) {
    unavailable.push("This browser does not report storage usage.");
  } else {
    try {
      const estimate = await sources.estimate();
      if (estimate && typeof estimate.usage === "number" && typeof estimate.quota === "number") {
        storage = { usedBytes: estimate.usage, quotaBytes: estimate.quota };
      } else {
        unavailable.push("This browser does not report storage usage.");
      }
    } catch {
      unavailable.push("Storage usage could not be read.");
    }
  }

  let stores: DiagnosticsStore[] = [];
  if (!sources.counts) {
    unavailable.push("Local record counts are unavailable.");
  } else {
    try {
      stores = await sources.counts();
    } catch {
      unavailable.push("Local record counts could not be read.");
    }
  }

  return {
    appVersion: sources.appVersion ?? null,
    environment: sources.environment ?? defaultEnvironment(),
    generatedAt: new Date(sources.now ?? Date.now()).toISOString(),
    storage,
    stores,
    unavailable,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Plain-text report for the clipboard. */
export function formatDiagnostics(report: DiagnosticsReport): string {
  const lines = [
    "MindSpool diagnostics",
    `Build: ${report.appVersion ?? "unknown"}`,
    `Environment: ${report.environment}`,
    `Generated: ${report.generatedAt}`,
    report.storage
      ? `Storage: ${formatBytes(report.storage.usedBytes)} used of ${formatBytes(report.storage.quotaBytes)}`
      : "Storage: not reported by this browser",
    "Local records (this account, this device):",
  ];
  if (report.stores.length === 0) {
    lines.push("  none recorded");
  } else {
    for (const store of report.stores) lines.push(`  ${store.name}: ${store.count}`);
  }
  if (report.unavailable.length > 0) {
    lines.push("Not reported:");
    for (const reason of report.unavailable) lines.push(`  ${reason}`);
  }
  lines.push("Nothing here is uploaded; it is read from this browser only.");
  return lines.join("\n");
}

/**
 * Read the build tag the page was served with, if it declares one.
 * (`index.html` carries `<meta name="build-version">`.)
 */
export function readBuildVersion(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): string | null {
  if (!doc) return null;
  const meta = doc.querySelector('meta[name="build-version"]');
  const content = meta?.getAttribute("content")?.trim();
  return content ? content : null;
}
