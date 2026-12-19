/**
 * Privacy-safe summarization of browser CSP violation reports (M-2/E7).
 *
 * The /client-errors endpoint refuses to ingest untrusted payloads because
 * raw client content can carry private data. CSP reports are narrower, but
 * the same doctrine applies: never log the raw body. Only allowlisted,
 * bounded, origin-sanitized fields leave this module — enough to measure
 * "CSP violations → 0" without ingesting user content.
 */
export interface CspReportSummary {
  directive: string;
  disposition: string;
  documentOrigin: string;
  blockedOrigin: string;
}

const MAX_FIELD = 256;

function originOnly(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  if (value === "inline" || value === "eval") return value.slice(0, MAX_FIELD);
  try {
    return new URL(value).origin.slice(0, MAX_FIELD);
  } catch {
    // Not a URL (e.g. "data", "about:blank"): keep only a short token.
    return value.split(/[?#]/)[0].slice(0, MAX_FIELD);
  }
}

function bounded(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_FIELD) : "";
}

/**
 * Extract a bounded summary from either report format:
 * legacy `{"csp-report": {...}}` or Reporting API `[{"body": {...}}]`.
 */
export function summarizeCspReport(body: unknown): CspReportSummary | null {
  if (Array.isArray(body)) {
    const first = body[0];
    const inner = (first as { body?: unknown } | null)?.body;
    return inner && typeof inner === "object" ? summarizeCspReport({ "csp-report": inner }) : null;
  }
  if (!body || typeof body !== "object") return null;
  const report = (body as Record<string, unknown>)["csp-report"];
  if (!report || typeof report !== "object") return null;
  const r = report as Record<string, unknown>;
  const directive = bounded(r["effective-directive"] || r["violated-directive"]);
  if (!directive) return null;
  return {
    directive,
    disposition: bounded(r["disposition"]) || "enforce",
    documentOrigin: originOnly(r["document-uri"]),
    blockedOrigin: originOnly(r["blocked-uri"]),
  };
}
