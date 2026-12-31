/**
 * "Your knowledge is missing here." Picks open posts for someone with a
 * verified record in their field. The pull is a real gap, stated truthfully:
 * no invented urgency, countdown, streak or vote totals, and at most three.
 * Disagreement counts only as a reason an answer would help.
 */
export interface CallCandidate {
  postId: string;
  authorId: string;
  domains: readonly string[];
  createdAt: number;
  /** Weighted support and opposition (Lunch ⅓, House ⅔, Life 1). */
  agreeWeight: number;
  disagreeWeight: number;
  responderIds: readonly string[];
  /** Under brigade or ring damping: never used to draw people in. */
  damped: boolean;
}
export interface KnowledgeCall {
  postId: string;
  domain: string;
  reasons: string[];
}

const DAY = 86_400_000;
export const CALL_LIMITS = { max: 3, maxAgeMs: 14 * DAY, halfLifeMs: 7 * DAY, rareHolders: 5 } as const;

export function selectKnowledgeCalls(
  userId: string,
  /** domain -> everyone with a verified record in it, including this person. */
  holders: ReadonlyMap<string, ReadonlySet<string>>,
  candidates: readonly CallCandidate[],
  now: number,
): KnowledgeCall[] {
  const scored: (KnowledgeCall & { score: number })[] = [];
  for (const post of candidates) {
    const age = now - post.createdAt;
    if (post.damped || post.authorId === userId || age < 0 || age > CALL_LIMITS.maxAgeMs) continue;
    if (post.responderIds.includes(userId)) continue;
    let best: (KnowledgeCall & { score: number }) | null = null;
    for (const domain of post.domains) {
      const known = holders.get(domain);
      if (!known?.has(userId) || post.responderIds.some((id) => known.has(id))) continue;
      const total = post.agreeWeight + post.disagreeWeight;
      const minority = total ? Math.min(post.agreeWeight, post.disagreeWeight) / total : 0;
      const split = Math.min(post.agreeWeight, post.disagreeWeight) >= 1 && minority >= 0.3;
      const rare = known.size <= CALL_LIMITS.rareHolders;
      const name = domain.replace(/[-_.:]+/g, " ");
      const reasons = [`Nobody with a verified record in ${name} has replied yet.`];
      if (split) reasons.push("Readers are divided, and evidence would help.");
      if (rare) reasons.push(`Few people here have a verified record in ${name}.`);
      const score = (split ? 0.4 * minority * 2 : 0) + 0.35 / known.size + 0.25 * 2 ** (-age / CALL_LIMITS.halfLifeMs);
      if (!best || score > best.score) best = { postId: post.postId, domain, reasons, score };
    }
    if (best) scored.push(best);
  }
  return scored
    .sort((a, b) => b.score - a.score || a.postId.localeCompare(b.postId))
    .slice(0, CALL_LIMITS.max)
    .map(({ score: _score, ...call }) => call);
}
