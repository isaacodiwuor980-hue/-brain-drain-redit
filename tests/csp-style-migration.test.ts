import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCsp, buildCspReportOnly, injectStyleNonces } from "../lib/csp";
import { summarizeCspReport } from "../api-server/src/lib/csp-report";

const serverSource = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const workerSource = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
const routesSource = readFileSync(
  new URL("../api-server/src/routes/csp-report.ts", import.meta.url),
  "utf8",
);
const routerIndexSource = readFileSync(
  new URL("../api-server/src/routes/index.ts", import.meta.url),
  "utf8",
);

describe("style-CSP migration behind report-only (M-2/E7)", () => {
  it("keeps the enforced policy byte-for-byte unchanged until the release flip", () => {
    expect(
      buildCsp({ supabaseAuthOrigin: "https://x.supabase.co", frameAncestors: "'self'" }),
    ).toBe(
      `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' blob: data: https:; connect-src 'self' https://x.supabase.co https://api.pwnedpasswords.com; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self';`,
    );
  });

  it("targets nonce-based style-src-elem with a documented attr residual in report-only", () => {
    const ro = buildCspReportOnly({
      nonce: "TESTNONCE",
      supabaseAuthOrigin: "",
      frameAncestors: "'self'",
    });
    expect(ro).toContain(`style-src-elem 'self' 'nonce-TESTNONCE' https://fonts.googleapis.com`);
    expect(ro).toContain("style-src-attr 'unsafe-inline'");
    expect(ro).toContain("report-uri /api/csp-report");
    expect(ro).toContain("script-src 'self'");
    // frame-ancestors is ignored — and logged as a console error — in a
    // report-only policy, so only the enforced header may carry it.
    expect(ro).not.toContain("frame-ancestors");
    // The old combined directive must be gone from the target policy.
    expect(ro).not.toContain("style-src 'self' 'unsafe-inline'");
  });

  it("injects the per-request nonce into every inline style element", () => {
    const html = '<head><style>a{}</style><style id="t">b{}</style><title>x</title></head>';
    const out = injectStyleNonces(html, "N1");
    expect(out).toContain('<style nonce="N1">a{}</style>');
    expect(out).toContain('<style nonce="N1" id="t">b{}</style>');
    expect(out).toContain("<title>x</title>");
    expect(injectStyleNonces("<head><title>x</title></head>", "N1")).not.toContain("nonce");
  });

  it("wires report-only header, nonce injection and the report endpoint across Node and Worker SSR", () => {
    expect(serverSource).toContain("buildCspReportOnly(");
    expect(serverSource).toContain("injectStyleNonces(");
    expect(serverSource).toContain("injectStyleNonces(renderDataQualityPage");
    expect(serverSource).toContain("Content-Security-Policy-Report-Only");
    expect(serverSource).toContain("Reporting-Endpoints");
    expect(workerSource).toContain("buildCspReportOnly(");
    expect(workerSource).toContain("injectStyleNonces(renderDataQualityPage");
    expect(workerSource).toContain("Content-Security-Policy-Report-Only");
    expect(workerSource).toContain("Reporting-Endpoints");
    expect(routerIndexSource).toContain("cspReportRouter");
    expect(routesSource).toContain('"/csp-report"');
  });

  it("summarizes reports to allowlisted origins only — never raw payloads", () => {
    const summary = summarizeCspReport({
      "csp-report": {
        "document-uri": "https://app.example/feed?token=SECRET",
        "blocked-uri": "https://evil.example/x?k=SECRET",
        "violated-directive": "style-src-elem",
        disposition: "report",
        "source-file": "must-not-appear",
      },
    });
    expect(summary).toEqual({
      directive: "style-src-elem",
      disposition: "report",
      documentOrigin: "https://app.example",
      blockedOrigin: "https://evil.example",
    });
    // Reporting API array format
    expect(
      summarizeCspReport([
        { body: { "effective-directive": "style-src-attr", "document-uri": "https://a.example/" } },
      ]),
    ).toEqual({
      directive: "style-src-attr",
      disposition: "enforce",
      documentOrigin: "https://a.example",
      blockedOrigin: "",
    });
    expect(summarizeCspReport({ junk: true })).toBeNull();
    expect(summarizeCspReport("string")).toBeNull();
  });

  it("logs only the sanitized summary, with raw-body ingestion refused elsewhere", () => {
    expect(routesSource).toContain("logger.warn({ csp: summary }");
    expect(routesSource).not.toMatch(/logger\.\w+\(\s*req\.body/);
    expect(routesSource).toContain('limit: "32kb"');
  });
});
