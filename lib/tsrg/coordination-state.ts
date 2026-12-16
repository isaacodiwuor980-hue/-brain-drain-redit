/**
 * Server-supplied coordination-risk/dampening inputs for TSRG ranking.
 *
 * These rows describe temporary brigade/ring coordination signals only.
 * They are NOT moderation decisions, report outcomes, blocks, visibility,
 * factuality, expertise or proof that an account acted abusively.
 *
 * The caller must independently authorize every candidate and its viewer
 * before ranking. Missing or incomplete coordination data fails closed:
 * callers must use their explicitly approved fallback, never assume that
 * a missing signal means a clean post.
 */
export interface TsrgCoordinationSignalRow {
  post_id: string;
  brigade_damping: number;
  brigade_until: string | null;
  ring_damping: number;
  ring_until: string | null;
}

/**
 * Index one complete coordination-signal row per candidate.
 *
 * This function validates shape and coverage only. It does not verify the
 * provenance or correctness of the upstream risk assessment and does not
 * authorize content or perform moderation.
 */
export function indexCompleteTsrgCoordinationSignals(
  candidateIds: readonly string[],
  rows: readonly TsrgCoordinationSignalRow[],
): Map<string, TsrgCoordinationSignalRow> {
  if (
    !Array.isArray(candidateIds) ||
    candidateIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(id))
  ) {
    throw new RangeError("Invalid TSRG coordination candidate IDs");
  }
  const expected = new Set(candidateIds);
  if (expected.size !== candidateIds.length || rows.length !== expected.size) {
    throw new RangeError("Incomplete TSRG coordination signals");
  }

  const indexed = new Map<string, TsrgCoordinationSignalRow>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.post_id !== "string" ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(row.post_id) ||
      !expected.has(row.post_id) ||
      indexed.has(row.post_id) ||
      !Number.isFinite(row.brigade_damping) ||
      row.brigade_damping < 0 ||
      row.brigade_damping > 1 ||
      !Number.isFinite(row.ring_damping) ||
      row.ring_damping < 0 ||
      row.ring_damping > 1 ||
      (row.brigade_until !== null &&
        (typeof row.brigade_until !== "string" || !Number.isFinite(Date.parse(row.brigade_until)))) ||
      (row.ring_until !== null &&
        (typeof row.ring_until !== "string" || !Number.isFinite(Date.parse(row.ring_until))))
    ) {
      throw new RangeError("Invalid TSRG coordination signal");
    }
    indexed.set(row.post_id, row);
  }

  if (indexed.size !== expected.size) {
    throw new RangeError("Incomplete TSRG coordination signals");
  }
  return indexed;
}
