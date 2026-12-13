import { estimateWeightedAgreement, type AgreementTier } from "./weighted-agreement";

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
  /** Weighted agreement support heuristic; never content quality, expertise, or truth confidence. */
  supportSignal: number;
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
      typeof candidate.authorId !== "string" || !candidate.authorId ||
      typeof candidate.topicId !== "string" || !candidate.topicId ||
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
      typeof vote.voterId !== "string" || !vote.voterId ||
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
    const trustedVotes: Array<{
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
      trustedVotes.push({
        voterId,
        direction: rows[0].direction,
        tier: rows[0].tier,
        trust: 1,
      });
    }

    const agreement = estimateWeightedAgreement(trustedVotes);
    // No votes means unknown support, not low quality. This v1 ranker has no
    // verified content-quality or domain-expertise input; keep support explicit
    // and separately named so it cannot be mistaken for evidence quality.
    const supportSignal = agreement?.lowerBound ?? 0.5;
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
      Math.max(1, ambiguousVoteCount + trustedVotes.length);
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
      explicitVoteCount: trustedVotes.length,
      ambiguousVoteCount,
    };
  });

  ranked.sort((a, b) =>
    b.rankingScore - a.rankingScore ||
    b.createdAt - a.createdAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // Soft rolling caps limit a single author/topic dominating a page. The
  // highest-ranked eligible candidate is selected first; when all remaining
  // items exceed a cap, keep the best remaining candidate rather than lose it.
  const remaining = [...ranked];
  const result: LiveTsrgRankedCandidate[] = [];
  while (remaining.length) {
    const recent = result.slice(-WINDOW_SIZE);
    const eligibleIndex = remaining.findIndex((candidate) =>
      recent.filter((item) => item.authorId === candidate.authorId).length < AUTHOR_CAP &&
      recent.filter((item) => item.topicId === candidate.topicId).length < TOPIC_CAP,
    );
    result.push(remaining.splice(eligibleIndex < 0 ? 0 : eligibleIndex, 1)[0]);
  }

  return result;
}
