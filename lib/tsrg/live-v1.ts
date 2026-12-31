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
  /** Server-derived account standing in [0.1, 1]; see voter-standing.ts. */
  trust?: number;
  newcomer?: boolean;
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
/** Largest lift for support that crosses camps. */
const BRIDGE_BONUS = 0.06;
const BRIDGE_PAIRS_FOR_FULL_BONUS = 3;
/** Two people count as usually opposed only after this much shared history. */
const BRIDGE_MIN_SHARED = 3;
const BRIDGE_MIN_OPPOSED_SHARE = 0.6;
const BRIDGE_MAX_SUPPORTERS = 60;

/**
 * Counts separate pairs of supporters who usually disagree on *other* posts in
 * this window. Each person can be in one pair only, so a single contrarian
 * cannot manufacture many bridges.
 */
function countBridges(
  postId: string,
  supporters: readonly string[],
  history: ReadonlyMap<string, ReadonlyMap<string, "agree" | "disagree">>,
): number {
  const pool = [...supporters].sort().slice(0, BRIDGE_MAX_SUPPORTERS);
  const used = new Set<string>();
  let bridges = 0;
  for (let i = 0; i < pool.length && bridges < BRIDGE_PAIRS_FOR_FULL_BONUS; i++) {
    if (used.has(pool[i])) continue;
    const first = history.get(pool[i]);
    if (!first) continue;
    for (let j = i + 1; j < pool.length; j++) {
      if (used.has(pool[j])) continue;
      const second = history.get(pool[j]);
      if (!second) continue;
      let shared = 0;
      let opposed = 0;
      for (const [other, direction] of first) {
        if (other === postId) continue;
        const theirs = second.get(other);
        if (!theirs) continue;
        shared++;
        if (theirs !== direction) opposed++;
      }
      if (shared >= BRIDGE_MIN_SHARED && opposed / shared >= BRIDGE_MIN_OPPOSED_SHARE) {
        used.add(pool[i]).add(pool[j]);
        bridges++;
        break;
      }
    }
  }
  return bridges;
}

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
 * candidate window; it is not a truth classifier. Only explicit tier choices
 * contribute vote evidence, and an author's vote on their own post is ignored.
 * Brigade and ring flags only shrink the lift that votes gave a post: they can
 * never push it below where it would sit with no votes, so flags cannot be
 * used as a weapon against someone else's post.
 * Duplicate/dual-direction voter rows are excluded before aggregation. They
 * carry no extra penalty: that penalty depended on how many others had voted,
 * so a weightless Mouth vote could move a post's score.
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

  // How each established voter voted across the window, one row per post.
  const history = new Map<string, Map<string, "agree" | "disagree">>();
  for (const [postId, voters] of voteGroups) {
    for (const [voterId, rows] of voters) {
      if (rows.length !== 1 || rows[0].newcomer === true) continue;
      const mine = history.get(voterId) ?? new Map<string, "agree" | "disagree">();
      mine.set(postId, rows[0].direction);
      history.set(voterId, mine);
    }
  }

  const ranked = candidates.map((candidate) => {
    const voters = voteGroups.get(candidate.id) ?? new Map<string, LiveTsrgVote[]>();
    const distinctVoterRows: Array<{
      voterId: string;
      direction: "agree" | "disagree";
      tier: AgreementTier;
      trust: number;
      newcomer: boolean;
    }> = [];
    let ambiguousVoteCount = 0;

    for (const [voterId, rows] of voters) {
      if (voterId === candidate.authorId) continue;
      // Do not count a dual-direction or duplicate row as independent evidence.
      if (rows.length !== 1) {
        ambiguousVoteCount += rows.length;
        continue;
      }
      distinctVoterRows.push({
        voterId,
        direction: rows[0].direction,
        tier: rows[0].tier,
        trust: rows[0].trust ?? 1,
        newcomer: rows[0].newcomer === true,
      });
    }

    // Fixed summation order: decimal weights added in a different order differ
    // in the last digit, which is enough to flip two otherwise tied posts.
    distinctVoterRows.sort((a, b) =>
      a.tier.localeCompare(b.tier) || a.direction.localeCompare(b.direction) || a.trust - b.trust);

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
    const brigadeDamping = candidate.brigadeUntil && candidate.brigadeUntil > now
      ? candidate.brigadeDamping ?? 1
      : 1;
    const ringDamping = candidate.ringUntil && candidate.ringUntil > now
      ? candidate.ringDamping ?? 1
      : 1;

    let countedSupport = supportSignal > 0.5
      ? 0.5 + (supportSignal - 0.5) * brigadeDamping * ringDamping
      : supportSignal;
    // Anyone can aim throwaway accounts at a rival's post to get it flagged.
    // A brigade brake therefore never takes a post below what its established
    // voters earned without them.
    if (brigadeDamping < 1 && distinctVoterRows.some((row) => row.newcomer)) {
      const established = estimateWeightedAgreement(distinctVoterRows.filter((row) => !row.newcomer));
      const earned = 0.5 + ((established?.wilsonAdjustedShare ?? 0.5) - 0.5) * ringDamping;
      countedSupport = Math.max(countedSupport, Math.min(supportSignal, earned));
    }
    // Comments and reposts are deliberately not scored: no exposure-qualified
    // signal for them exists yet.
    // Bridging: a post that people from opposing camps both back is lifted.
    // Outrage that only one camp cheers earns nothing here.
    const bridges = countedSupport > 0.5
      ? countBridges(
          candidate.id,
          distinctVoterRows
            .filter((row) => row.direction === "agree" && !row.newcomer && row.tier !== "mouth")
            .map((row) => row.voterId),
          history,
        )
      : 0;
    const bridgeBonus =
      BRIDGE_BONUS * (bridges / BRIDGE_PAIRS_FOR_FULL_BONUS) * brigadeDamping * ringDamping;
    const rankingScore = Math.max(0, Math.min(1,
      0.5 * countedSupport + 0.25 * recency + 0.2 * topicInterest + bridgeBonus,
    ));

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
