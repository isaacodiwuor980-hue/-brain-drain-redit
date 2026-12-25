/**
 * House = reads as verifiable or institutional evidence. Mouth = word of
 * mouth or lived experience. It is the readers' view of the kind of source,
 * not a finding that the comment is true or false.
 */
export type CommentSourceLabel = "house" | "mouth" | "unclassified";
export const MIN_SOURCE_VOTES = 3;

/** 80% one-sided Wilson lower bound. Kept here so no ranking module reaches the client. */
function wilsonLow(win: number, lose: number): number {
  const n = win + lose, p = win / n, z2 = 1.281551565545 ** 2;
  return (p + z2 / (2 * n) - Math.sqrt(z2 * (p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n);
}

export function commentSourceLabel(houseVotes: number, mouthVotes: number): CommentSourceLabel {
  if (![houseVotes, mouthVotes].every((v) => Number.isSafeInteger(v) && v >= 0)) return "unclassified";
  if (houseVotes + mouthVotes < MIN_SOURCE_VOTES || houseVotes === mouthVotes) return "unclassified";
  const [win, lose] = houseVotes > mouthVotes ? [houseVotes, mouthVotes] : [mouthVotes, houseVotes];
  // Needs a clear majority, so a 3–2 split stays unclassified.
  return wilsonLow(win, lose) > 0.5 ? (houseVotes > mouthVotes ? "house" : "mouth") : "unclassified";
}
