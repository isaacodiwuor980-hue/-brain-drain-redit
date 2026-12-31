/**
 * Normalization for the mutual-match tag vocabulary (Offers / Needs /
 * Accessibility).
 *
 * Matching is a deterministic set intersection, so both sides of every
 * comparison must be normalized by the exact same code. The client normalizes
 * in `buildProfilePatch` before the PATCH leaves the browser; the API
 * normalizes again before the row is written, so a hand-crafted request can
 * never store a value the matcher would compare differently from what the
 * editor showed.
 *
 * Pure and dependency-free: no AI, no network, identical in browser and API.
 */

/** Maximum tags stored per list (each of offers/needs/accessibility). */
export const MAX_MATCH_TAGS = 30;
/** Maximum stored length of a single normalized tag. */
export const MAX_MATCH_TAG_LENGTH = 40;

/**
 * Normalizes one raw tag to the stored form:
 * NFKC → trim → lowercase → whitespace runs become `_` → drop everything
 * that is not a unicode letter, digit, `_` or `-` → bound the length.
 *
 * Returns null when nothing usable remains (empty input, punctuation-only),
 * so callers can silently drop the entry instead of storing "".
 *
 * Examples: "Math Tutoring" → "math_tutoring", "  Wholesale Buyer! " →
 * "wholesale_buyer", "web-dev" → "web-dev", "français" → "français".
 */
export function normalizeMatchTag(raw: string): string | null {
  const normalized = raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .slice(0, MAX_MATCH_TAG_LENGTH);
  return normalized.length > 0 ? normalized : null;
}

/**
 * Normalizes a whole list: drops unusable entries, deduplicates (first
 * occurrence wins, order preserved) and caps at MAX_MATCH_TAGS.
 * Tolerates non-array / non-string input so an untrusted payload can never
 * throw inside the sanitizer.
 */
export function normalizeMatchTags(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const tag = normalizeMatchTag(value);
    if (tag === null || seen.has(tag)) continue;
    seen.add(tag);
    output.push(tag);
    if (output.length >= MAX_MATCH_TAGS) break;
  }
  return output;
}

/**
 * Curated autocomplete vocabulary for the editor. Kept deliberately small:
 * suggestions guide users toward tags others actually search, while the input
 * still accepts custom tags. Displayed as-is (already normalized).
 */
export const OFFER_SUGGESTIONS = [
  "math_tutoring",
  "calculus",
  "farming",
  "maize",
  "web_dev",
  "design",
  "cooking",
  "carpentry",
  "business_strategy",
  "marketing",
  "translation",
  "music_lessons",
  "childcare",
  "repairs",
  "mentoring",
] as const;

export const NEED_SUGGESTIONS = [
  "math_help",
  "wholesale_buyer",
  "web_dev",
  "mentorship",
  "startup_advice",
  "job_referral",
  "farming_seeds",
  "photography",
  "catering",
  "delivery",
  "tutoring",
  "accounting",
  "customers",
] as const;

export const ACCESSIBILITY_SUGGESTIONS = [
  "wheelchair_accessible",
  "daytime_only",
  "verified_id",
  "local_meetup",
  "step_free_entry",
  "captioned",
  "quiet_space",
  "large_text",
] as const;
