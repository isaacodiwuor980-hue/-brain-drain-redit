/**
 * safe-href.ts — render-time guard for user-supplied links (F8).
 *
 * The server schema (`ProfilePatchSchema` in api-server/src/routes/me.ts) now
 * rejects any profile link that is not HTTP(S). This helper is defense in
 * depth: a row written before that restriction (or by any path that bypasses
 * the schema) must never become a live `javascript:` / `data:` href when the
 * profile renders it.
 *
 * Returns an href that is safe to place in `<a href>`, or `null` when the
 * value must not be linked at all. Legacy bare values ("example.com/me") get
 * an explicit `https://` prefix, matching what the profile page has always
 * displayed; values that already carry a scheme are only kept when it is
 * http(s).
 */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  // Control characters or whitespace can smuggle a second scheme past naive
  // checks; a real link never contains them.
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^https?:\/\//i.test(value)) return value;
  // Any other scheme (javascript:, data:, ftp:, mailto:, vbscript:, …).
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  // Protocol-relative or root-relative values are not profile links.
  if (/^[/\\]/.test(value)) return null;
  return `https://${value}`;
}
