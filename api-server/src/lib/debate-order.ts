/**
 * Reading order for top-level comments: alternate one from the other side with
 * one from everybody else, so a comment's position is not a plain vote readout.
 * `rows` must already be newest first.
 */
export function debateOrder(
  rows: ReadonlyArray<{ id: string; user_id: string }>,
  opposing: ReadonlySet<string>,
): Map<string, number> {
  const other = rows.filter((row) => opposing.has(row.user_id));
  const rest = rows.filter((row) => !opposing.has(row.user_id));
  const ranks = new Map<string, number>();
  for (let index = 0; index < Math.max(other.length, rest.length); index += 1) {
    for (const row of [other[index], rest[index]]) {
      if (row) ranks.set(row.id, ranks.size);
    }
  }
  return ranks;
}
