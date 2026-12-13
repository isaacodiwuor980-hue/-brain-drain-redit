export interface TsrgModerationStateRow {
  post_id: string;
  brigade_damping: number;
  brigade_until: string | null;
  ring_damping: number;
  ring_until: string | null;
}

/**
 * Build moderation state only when every candidate has exactly one valid row.
 * Missing state is not evidence that a post is clean: callers must fall back
 * to chronological ordering instead of silently assigning damping=1.
 */
export function indexCompleteTsrgModerationState(
  candidateIds: readonly string[],
  rows: readonly TsrgModerationStateRow[],
): Map<string, TsrgModerationStateRow> {
  const expected = new Set(candidateIds);
  if (expected.size !== candidateIds.length || rows.length !== expected.size) {
    throw new RangeError("Incomplete TSRG moderation state");
  }

  const indexed = new Map<string, TsrgModerationStateRow>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.post_id !== "string" ||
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
      throw new RangeError("Invalid TSRG moderation state");
    }
    indexed.set(row.post_id, row);
  }

  if (indexed.size !== expected.size) {
    throw new RangeError("Incomplete TSRG moderation state");
  }
  return indexed;
}
