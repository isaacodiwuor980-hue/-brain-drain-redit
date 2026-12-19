import { estimateWeightedAgreement, type AgreementTier } from "./weighted-agreement";

/**
 * A post-only reaction row supplied by a trusted server query.
 * Callers must filter for explicit tier provenance and authorize the candidate
 * before calling the ranker; this pure helper cannot prove either condition.
 */
export interface LiveTsrgVote {
  postId: string;
  voterId: string;
  direction: "agree" | "disagree";
  tier: AgreementTier;
}

export interface LiveTsrgCandidate {
  id: string;
  authorId: string;
  topicId: string;
  createdAt: number;
  commentCount: number;
  repostCount: number;
  brigadeDamping?: number;
  brigadeUntil?: number | null;
  ringDamping?: number;
  ringUntil?: number | null;
}

export interface LiveTsrgRankedCandidate extends LiveTsrgCandidate {
  /** Internal ranking value; callers must not return it as factual confidence. */
  rankingScore: number;
  /** Wilson-adjusted support center; never quality, expertise or truth confidence. */
  supportSignal: number;
  /** Distinct reaction rows after per-post voter deduplication, not trusted experts. */
  explicitVoteCount: number;
  ambiguousVoteCount: number;
}

const HALF_LIFE_MS = 72 * 60 * 60 * 1000;
const WINDOW_SIZE = 10;
const AUTHOR_CAP = 2;
const TOPIC_CAP = 4;

function finiteUnit(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be between zero and one`);
  }
  return value;
}

function validOptionalTimestamp(value: number | null | undefined): boolean {
  return value === undefined || value === null ||
    (Number.isFinite(value) && value >= 0);
}

/**
 * Deterministic windowed TSRG v1 baseline. It ranks one bounded, server-fetched
 * candidate page; it is not a truth classifier and it does not claim Sybil or
 * brigade detection. Only explicit tier choices contribute vote evidence.
 * Duplicate/dual-direction voter rows are excluded before aggregation.
 */
export function rankLiveTsrgWindow(
  candidates: readonly LiveTsrgCandidate[],
  votes: readonly LiveTsrgVote[],
  followedTopicIds: ReadonlySet<string>,
  now = Date.now(),
): LiveTsrgRankedCandidate[] {
  if (!Number.isFinite(now) || now < 0) throw new RangeError("Invalid ranking time");
  const ids = new Set<string>();
  const voteGroups = new Map<string, Map<string, LiveTsrgVote[]>>();

  for (const candidate of candidates) {
    if (
      !candidate ||
      typeof candidate.id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(candidate.id) ||
      ids.has(candidate.id) ||
      typeof candidate.authorId !== "string" ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(candidate.authorId) ||
      typeof candidate.topicId !== "string" ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(candidate.topicId) ||
      !Number.isFinite(candidate.createdAt) || candidate.createdAt <= 0 ||
      !Number.isSafeInteger(candidate.commentCount) || candidate.commentCount < 0 ||
      !Number.isSafeInteger(candidate.repostCount) || candidate.repostCount < 0 ||
      !validOptionalTimestamp(candidate.brigadeUntil) ||
      !validOptionalTimestamp(candidate.ringUntil)
    ) throw new RangeError("Invalid TSRG candidate");
    finiteUnit(candidate.brigadeDamping ?? 1, "brigadeDamping");
    finiteUnit(candidate.ringDamping ?? 1, "ringDamping");
    ids.add(candidate.id);
  }

  for (const vote of votes) {
    if (
      !vote ||
      !ids.has(vote.postId) ||
      typeof vote.voterId !== "string" ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(vote.voterId) ||
      (vote.direction !== "agree" && vote.direction !== "disagree") ||
      !["mouth", "lunch", "house", "life"].includes(vote.tier)
    ) throw new RangeError("Invalid TSRG vote");
    const voters = voteGroups.get(vote.postId) ?? new Map<string, LiveTsrgVote[]>();
    const current = voters.get(vote.voterId) ?? [];
    current.push(vote);
    voters.set(vote.voterId, current);
    voteGroups.set(vote.postId, voters);
  }

  const ranked = candidates.map((candidate) => {
    const voters = voteGroups.get(candidate.id) ?? new Map<string, LiveTsrgVote[]>();
    const distinctVoterRows: Array<{
      voterId: string;
      direction: "agree" | "disagree";
      tier: AgreementTier;
      trust: number;
    }> = [];
    let ambiguousVoteCount = 0;

    for (const [voterId, rows] of voters) {
      // Do not count a dual-direction or duplicate row as independent evidence.
      if (rows.length !== 1) {
        ambiguousVoteCount += rows.length;
        continue;
      }
      distinctVoterRows.push({
        voterId,
        direction: rows[0].direction,
        tier: rows[0].tier,
        // 1.0 is a neutral arithmetic multiplier, not verified user trust,
        // expertise, authority or a reputation score.
        trust: 1,
      });
    }

    const agreement = estimateWeightedAgreement(distinctVoterRows);
    // No votes means unknown support, not low quality. Use the symmetric
    // Wilson-adjusted center rather than its one-sided lower bound: balanced
    // evidence stays at 0.5, positive/negative evidence moves symmetrically,
    // and low evidence mass shrinks toward neutral. This is not truth confidence.
    const supportSignal = agreement?.wilsonAdjustedShare ?? 0.5;
    const age = Math.max(0, now - candidate.createdAt);
    const recency = Math.pow(2, -age / HALF_LIFE_MS);
    const topicInterest = followedTopicIds.size === 0
      ? 0.5
      : followedTopicIds.has(candidate.topicId) ? 1 : 0.35;
    // Engagement is neutral until a globally normalized, exposure-qualified
    // signal exists. Normalizing against this page's maximum made the same
    // post's score change when a cursor page contained different candidates.
    const engagement = 0.5;
    const ambiguityRatio = ambiguousVoteCount /
      Math.max(1, ambiguousVoteCount + distinctVoterRows.length);
    const ambiguityFactor = 1 - Math.min(0.5, ambiguityRatio * 0.5);

    const brigadeDamping = candidate.brigadeUntil && candidate.brigadeUntil > now
      ? candidate.brigadeDamping ?? 1
      : 1;
    const ringDamping = candidate.ringUntil && candidate.ringUntil > now
      ? candidate.ringDamping ?? 1
      : 1;

    const baseScore =
      0.5 * supportSignal +
      0.25 * recency +
      0.2 * topicInterest +
      0.05 * engagement;
    const rankingScore = Math.max(
      0,
      Math.min(1, baseScore * ambiguityFactor * brigadeDamping * ringDamping),
    );

    return {
      ...candidate,
      rankingScore,
      supportSignal,
      explicitVoteCount: distinctVoterRows.length,
      ambiguousVoteCount,
    };
  });

  ranked.sort((a, b) =>
    b.rankingScore - a.rankingScore ||
    b.createdAt - a.createdAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // Soft rolling caps limit a single author/topic dominating a page. Track
  // rolling-window counts incrementally instead of slicing/filtering per step.
  // The highest-ranked eligible candidate is selected first; when all remaining
  // items exceed a cap, keep the best remaining candidate rather than lose it.
  const remaining = [...ranked];
  const result: LiveTsrgRankedCandidate[] = [];
  const authorCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();
  const inc = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  const dec = (map: Map<string, number>, key: string) => {
    const next = (map.get(key) ?? 0) - 1;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  };
  while (remaining.length) {
    const eligibleIndex = remaining.findIndex(
      (candidate) =>
        (authorCounts.get(candidate.authorId) ?? 0) < AUTHOR_CAP &&
        (topicCounts.get(candidate.topicId) ?? 0) < TOPIC_CAP,
    );
    const chosen = remaining.splice(eligibleIndex < 0 ? 0 : eligibleIndex, 1)[0];
    result.push(chosen);
    inc(authorCounts, chosen.authorId);
    inc(topicCounts, chosen.topicId);
    if (result.length > WINDOW_SIZE) {
      const evicted = result[result.length - WINDOW_SIZE - 1];
      dec(authorCounts, evicted.authorId);
      dec(topicCounts, evicted.topicId);
    }
  }

  return result;
}
