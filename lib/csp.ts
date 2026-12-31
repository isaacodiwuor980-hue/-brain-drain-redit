/**
 * CSP construction + style-nonce migration helpers (audit finding M-2 / E7).
 *
 * Migration strategy (per E7): ship the hardened style policy as
 * `Content-Security-Policy-Report-Only` FIRST, measure to zero violations,
 * then flip enforcement after a clean release. The ENFORCE header is
 * byte-for-byte unchanged until that flip — `buildCsp` is pinned by tests.
 *
 * Target policy mechanics (CSP3): a nonce present in `style-src-elem`
 * makes element-level `style-src` allowances moot, so inline <style> blocks
 * must carry the per-request nonce (server injects it at HTML-serve time via
 * `injectStyleNonces`). `style-src-attr 'unsafe-inline'` is a DOCUMENTED
 * RESIDUAL: React/Radix emit trusted, first-party-generated style attributes
 * at runtime whose values cannot be hashed in advance; user-supplied style
 * attributes never reach the DOM (lib/sanitize-html strips them).
 */
import { randomBytes } from "node:crypto";

export function createCspNonce(): string {
  return randomBytes(16).toString("base64");
}

export interface CspOptions {
  nonce: string;
  supabaseAuthOrigin: string;
  frameAncestors: string;
}

/** The current enforced policy — MUST stay identical until the E7 flip. */
export function buildCsp(opts: Omit<CspOptions, "nonce">): string {
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' blob: data: https:; connect-src 'self' ${opts.supabaseAuthOrigin}${opts.supabaseAuthOrigin ? " https://api.pwnedpasswords.com" : ""}; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors ${opts.frameAncestors};`;
}

/**
 * The hardened target policy, measured via report-only before enforcement.
 *
 * `frame-ancestors` is intentionally omitted: CSP requires it to be ignored in
 * a report-only policy (browsers log a console error for it), and the enforced
 * header already carries the authoritative value.
 */
export function buildCspReportOnly(opts: CspOptions): string {
  const connectSources = ["'self'", opts.supabaseAuthOrigin].filter(Boolean).join(" ");
  return `default-src 'self'; script-src 'self'; style-src-elem 'self' 'nonce-${opts.nonce}' https://fonts.googleapis.com; style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' blob: data: https:; connect-src ${connectSources}; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; report-uri /api/csp-report;`;
}

/**
 * Inject the per-request nonce into every inline <style> element so the
 * nonce-based `style-src-elem` policy accepts it. No-op when the document
 * has no inline styles (the current prod build extracts all CSS to files).
 */
export function injectStyleNonces(html: string, nonce: string): string {
  return html.replace(/<style\b/gi, `<style nonce="${nonce}"`);
}
