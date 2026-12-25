/**
 * api-server/src/lib/validators.ts — Shared request-param validators.
 *
 * Phase 4: extracts the UUID + slug regex checks duplicated across
 * experts.ts, mentors.ts, brains.ts, skills.ts, etc. Centralizing them
 * here means a future tightening (e.g. stricter UUID v4) only touches
 * one file.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
 * Validate an external HTTP/HTTPS URL without embedded credentials.
 * Rejects javascript:, data:, file:, etc. even when z.string().url() passes.
 */
export function isSafeHttpUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * Escape a user-supplied term so it matches literally inside a PostgREST
 * `ilike.`/`like.` operand.
 *
 * PostgREST translates every `*` in a `like`/`ilike` operand to the SQL `%`
 * wildcard and passes the rest through as a bound parameter (its parser reads
 * simple-operator operands verbatim: `pSingleVal = many anyChar`, and does NOT
 * strip surrounding double quotes — see PostgREST issue #1943, still open).
 * Wrapping the value in `"…"` is therefore only correct inside `in.(…)` lists
 * and `and(...)`/`or(...)` trees; at the top level it changes the value and
 * makes `eq."x"` / `ilike."x"` match literal quote characters.
 *
 * SQL `LIKE` treats `%` and `_` as wildcards and uses `\` as the default escape
 * character, so all three (`\`, `%`, `_`) plus PostgREST's `*` mapping must be
 * backslash-escaped for a literal match. Without this, searching `u_` matched
 * `u1x`, `u_a`, … and searching `100%` matched everything starting with `100`.
 *
 * Filter-tree injection is prevented by construction: the operator prefix is a
 * server-owned constant and `URLSearchParams` percent-encodes `&`, `=`, `,`
 * and `.` in the value, so input can never reach a filter key or another
 * query parameter.
 */
export function escapePostgRESTLikePattern(value: string): string {
  return value.replace(/[\\%_*]/g, (match) => `\\${match}`);
}

/**
 * Strip characters that carry no meaning in an equality operand and could only
 * confuse logs or operators: control characters (including NUL/newlines) and
 * leading/trailing whitespace. Top-level `eq.` operands are otherwise passed
 * verbatim as a bound SQL parameter, so no quoting or grammar escaping is
 * needed (and quoting would break equality — see escapePostgRESTLikePattern).
 */
export function cleanPostgRESTEqualityValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
}
