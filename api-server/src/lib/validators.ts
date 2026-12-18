/**
 * api-server/src/lib/validators.ts — Shared request-param validators.
 *
 * Phase 4: extracts the UUID + slug regex checks duplicated across
 * experts.ts, mentors.ts, brains.ts, skills.ts, etc. Centralizing them
 * here means a future tightening (e.g. stricter UUID v4) only touches
 * one file.
 */

const UUID_RE = /^[0-9a-fA-F-]{36}$/;
const SLUG_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Validate that a string is a UUID (with optional dashes). Returns the
 * trimmed string if valid, null if invalid. Use for :id params that go
 * into PostgREST `eq.` filters (prevents filter-injection).
 */
export function validateUuid(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Validate that a string is a slug (alphanumeric + dash + underscore).
 * Returns the trimmed string if valid, null if invalid. Use for :id / :topic
 * params that go into PostgREST `eq.` filters.
 */
export function validateSlug(raw: unknown, maxLen = 120): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  return SLUG_RE.test(trimmed) ? trimmed : null;
}

/** Standard 400 response body for invalid params. */
export const INVALID_ID_BODY = { error: "Invalid id" } as const;

/**
 * Quote a user-supplied value for embedding inside a PostgREST filter operand
 * (`eq.`, `ilike.`, `fts.`, …).
 *
 * PostgREST filter values are structural, not opaque strings: its URL grammar
 * reserves `,` `.` `:` `*` `(` `)` (and `"`/`\` inside quoted values) and
 * documents that a value containing any of them "will have to be surrounded in
 * percent encoded double quotes `%22` for correct processing"
 * (https://docs.postgrest.org/en/latest/references/api/url_grammar.html).
 * `URLSearchParams` percent-encodes the string we pass, so returning literal
 * double quotes here produces the `%22` form the docs require; a `"` or `\` in
 * the value is backslash-escaped inside the quotes as documented.
 *
 * This keeps the whole value as one literal operand instead of letting a
 * comma, paren or dot from user input alter the filter tree. Values already
 * constrained to UUIDs/slugs do not need it — they cannot contain reserved
 * characters.
 */
export function quotePostgRESTFilterValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
