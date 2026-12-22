/**
 * Request-derived origin for SSR link/canonical output (deep-debug 2026-12-18).
 *
 * The Host header is attacker-controlled. Interpolating it raw into HTML,
 * XML, or JSON-LD enables reflected markup injection (/data-quality) and
 * canonical/sitemap poisoning. This helper accepts only syntactically valid
 * hostname[:port] or bracketed-IPv6[:port] values; anything else falls back
 * to a configured origin (or empty). HTML escaping at the render boundary
 * stays as defense-in-depth.
 */
const HOSTNAME =
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const BRACKETED_IPV6 = /^\[[0-9a-fA-F:.]+\]$/;

export function isValidRequestHost(host: string | undefined): boolean {
  if (!host) return false;
  // Split an optional :port suffix (last colon, outside bracketed IPv6).
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close === -1) return false;
    const port = host.slice(close + 1);
    if (port && !/^:\d{1,5}$/.test(port)) return false;
    return BRACKETED_IPV6.test(host.slice(0, close + 1));
  }
  const idx = host.lastIndexOf(":");
  if (idx !== -1) {
    if (!/^\d{1,5}$/.test(host.slice(idx + 1))) return false;
    return HOSTNAME.test(host.slice(0, idx));
  }
  return HOSTNAME.test(host);
}

/**
 * Build an absolute origin from a request. Returns `fallback` for any Host
 * that is not a plain hostname (quotes, slashes, spaces, control chars, …).
 *
 * When `canonical` is set (operator-configured, e.g. CANONICAL_ORIGIN), it
 * wins outright: a syntactically valid but attacker-chosen Host must never
 * reach canonical/sitemap/SEO output (host-header poisoning). The request
 * origin is only used where no canonical is configured (dev, previews).
 */
export function safeRequestOrigin(
  protocol: string | undefined,
  host: string | undefined,
  fallback = "",
  canonical = "",
): string {
  const trimmedCanonical = canonical.replace(/\/+$/, "");
  if (trimmedCanonical) return trimmedCanonical;
  if (!isValidRequestHost(host)) return fallback;
  const scheme = protocol === "https" ? "https" : "http";
  return `${scheme}://${host}`;
}
