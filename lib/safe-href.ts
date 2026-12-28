/**
 * Normalize a profile link to a safe HTTP(S) URL.
 * Bare domains are upgraded to HTTPS; explicit non-web schemes and
 * protocol-relative URLs are rejected instead of being made clickable.
 */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith("//") || trimmed.includes("\\")) return null;
  for (const character of trimmed) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const candidate = hasScheme ? trimmed : "https://" + trimmed;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || !url.hostname.includes(".") || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_DATA_IMAGE_URL_LENGTH = 2_000_000;

/**
 * Validate a cover/avatar image URL before embedding it inside CSS `url(...)`.
 * Accepts safe HTTP(S) URLs or raster `data:image/*;base64,...` URIs and
 * rejects quotes, parentheses, backslashes, SVG payloads, and non-web schemes.
 */
export function safeCssImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^data:/i.test(trimmed)) {
    if (trimmed.length > MAX_DATA_IMAGE_URL_LENGTH) return null;
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
  }
  if (!/^https?:/i.test(trimmed)) return null;
  const safe = safeHref(trimmed);
  if (!safe || /["'()\\\s]/.test(safe)) return null;
  return safe;
}
