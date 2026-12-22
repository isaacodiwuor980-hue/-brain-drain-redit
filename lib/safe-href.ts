/**
 * Defense-in-depth guard for user-supplied profile links.
 * Only HTTP(S) destinations become clickable links; unsafe or malformed values
 * remain visible as text rather than becoming active hrefs.
 */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  if (/^[/\\]/.test(value)) return null;
  return "https://" + value;
}
