/**
 * Chronotype histogram helpers.
 *
 * `hourly_activity` is a 24-bucket counter indexed by the account's local
 * hour. The activity endpoint increments one bucket per authenticated
 * interaction; the matcher compares whole histograms with cosine similarity
 * (see score.ts). Everything here is pure so the increment logic is
 * unit-testable without a database.
 */

export const HOURS_PER_DAY = 24;

/**
 * Increments the bucket for `hour` (0–23) on a copy of the histogram.
 * Invalid input (bad hour, wrong length, non-array) returns a fresh
 * zeroed histogram with just that hour counted — never throws, never
 * mutates the caller's array.
 */
export function incrementHour(
  current: unknown,
  hour: number,
  cap = 10_000,
): number[] {
  const histogram = Array.isArray(current) && current.length === HOURS_PER_DAY
    ? current.map((value) =>
        Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), cap) : 0,
      )
    : new Array(HOURS_PER_DAY).fill(0);

  if (!Number.isInteger(hour) || hour < 0 || hour >= HOURS_PER_DAY) return histogram;
  histogram[hour] = Math.min(histogram[hour] + 1, cap);
  return histogram;
}

/**
 * Normalizes a stored histogram from the database: PostgREST may hand back
 * numeric strings or a malformed legacy value; anything unusable becomes
 * null (matcher treats as neutral), not zeros (which would read as
 * "active at no hour" and distort cosine similarity).
 */
export function normalizeHistogram(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== HOURS_PER_DAY) return null;
  const buckets = value.map((entry) => {
    const numeric = typeof entry === "string" ? Number(entry) : entry;
    return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
  });
  return buckets.every((bucket) => bucket === 0) ? null : buckets;
}
