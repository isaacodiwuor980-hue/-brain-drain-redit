/**
 * Normalize a profile link to a safe HTTP(S) URL.
 * Bare domains are upgraded to HTTPS; explicit non-web schemes and
 * protocol-relative URLs are rejected instead of being made clickable.
 */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith("//") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const candidate = hasScheme ? trimmed : "https://" + trimmed;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}
