/**
 * Brigade and voting-ring heuristics that produce post_flag_state damping.
 * A flag is a ranking brake with an expiry, never a finding of abuse.
 * Only upvotes are assessed: damping a post for a downvote pile-on would
 * reward the people piling on. Callers pass only votes that carry ranking
 * weight (Lunch, House, Life): Mouth votes lift nothing, so they must not be
 * able to push anyone down.
 */
import { cusumBrigade, detectRings } from "./index";
import { voterStanding } from "./voter-standing";
import { estimateWeightedAgreement, type AgreementTier, type AgreementVote } from "./weighted-agreement";

export interface CoordinationVote { postId: string; voterId: string; at: number; tier?: AgreementTier }
export interface CoordinationInput {
  upvotes: readonly CoordinationVote[];
  /** voter id -> account creation time. Unknown accounts are treated as established. */
  accountCreatedAt: ReadonlyMap<string, number>;
  authorByPost: ReadonlyMap<string, string>;
  /** With tiers on the votes, these let a ring brake spare everyone outside the ring. */
  downvotes?: readonly CoordinationVote[];
  verifiedExperts?: ReadonlySet<string>;
  now: number;
}
export interface CoordinationFlag {
  brigade?: { damping: number; until: number };
  ring?: { damping: number; until: number };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const COORDINATION_LIMITS = {
  brigadeMinVotes: 10,
  brigadeNewAccountDays: 7,
  brigadeNewAccountShare: 0.6,
  brigadeDamping: 0.35,
  brigadeHoldMs: DAY,
  ringMinMembers: 8,
  ringMinSharedPosts: 3,
  ringMinJaccard: 0.5,
  ringTopAuthorShare: 0.6,
  ringMinPostShare: 0.5,
  ringDamping: 0.6,
  ringHoldMs: 7 * DAY,
} as const;

/**
 * A ring can aim its votes at a rival's post, so the brake never takes a post
 * below what the voters outside the ring earned for it. Without tiers there is
 * nothing to measure and the full brake applies.
 */
function ringDampingFor(input: CoordinationInput, postId: string, ring: ReadonlySet<string>): number {
  const author = input.authorByPost.get(postId);
  const votes = new Map<string, AgreementVote | null>();
  const sides = [["agree", input.upvotes], ["disagree", input.downvotes ?? []]] as const;
  for (const [direction, rows] of sides) {
    for (const { postId: id, voterId, at, tier } of rows) {
      if (id !== postId || voterId === author || !tier || at > input.now) continue;
      const standing = voterStanding(input.accountCreatedAt.get(voterId), input.verifiedExperts?.has(voterId) ?? false, input.now);
      // Voting both ways is ambiguous; the ranker counts neither.
      const seen = votes.get(voterId);
      if (seen === undefined) votes.set(voterId, { voterId, direction, tier, ...standing });
      else if (seen && seen.direction !== direction) votes.set(voterId, null);
    }
  }
  const all = [...votes.values()].filter((vote): vote is AgreementVote => vote !== null)
    .sort((a, b) => a.tier.localeCompare(b.tier) || a.direction.localeCompare(b.direction) || a.trust - b.trust);
  const share = (rows: AgreementVote[]) => estimateWeightedAgreement(rows)?.wilsonAdjustedShare ?? 0.5;
  const full = share(all);
  if (full <= 0.5) return COORDINATION_LIMITS.ringDamping;
  const needed = (share(all.filter((vote) => !ring.has(vote.voterId))) - 0.5) / (full - 0.5);
  // Rounded up, so storing it can never push the post below that floor.
  return Math.min(1, Math.max(COORDINATION_LIMITS.ringDamping, Math.ceil(needed * 100) / 100));
}

export function detectCoordination(input: CoordinationInput): Map<string, CoordinationFlag> {
  const L = COORDINATION_LIMITS;
  // One vote per account per post, earliest first.
  const byPost = new Map<string, Map<string, number>>();
  for (const { postId, voterId, at } of input.upvotes) {
    if (!postId || !voterId || !Number.isFinite(at) || at > input.now) continue;
    // The ranker ignores self-votes, so they are not evidence here either.
    if (input.authorByPost.get(postId) === voterId) continue;
    const voters = byPost.get(postId) ?? new Map<string, number>();
    voters.set(voterId, Math.min(at, voters.get(voterId) ?? at));
    byPost.set(postId, voters);
  }

  const hourly = new Map<string, Map<number, number>>();
  for (const [postId, voters] of byPost) {
    const buckets = new Map<number, number>();
    for (const at of voters.values()) buckets.set(Math.floor(at / HOUR), (buckets.get(Math.floor(at / HOUR)) ?? 0) + 1);
    hourly.set(postId, buckets);
  }

  const flags = new Map<string, CoordinationFlag>();
  const flag = (postId: string) => {
    let value = flags.get(postId);
    if (!value) flags.set(postId, (value = {}));
    return value;
  };

  for (const [postId, voters] of byPost) {
    if (voters.size < L.brigadeMinVotes) continue;
    // Baseline excludes the post under test so a burst cannot raise its own bar.
    const others = [...hourly].filter(([id]) => id !== postId).flatMap(([, b]) => [...b.values()]);
    const mean = others.length ? others.reduce((a, b) => a + b, 0) / others.length : 1;
    const stdev = others.length
      ? Math.max(1, Math.sqrt(others.reduce((a, b) => a + (b - mean) ** 2, 0) / others.length))
      : 1;
    const ordered = [...voters].sort((a, b) => a[1] - b[1]);
    let start = 0;
    let newInWindow = 0;
    const isNew = ([voterId, at]: [string, number]) => {
      const created = input.accountCreatedAt.get(voterId);
      return created !== undefined && at - created < L.brigadeNewAccountDays * DAY;
    };
    for (let end = 0; end < ordered.length; end++) {
      if (isNew(ordered[end])) newInWindow++;
      while (ordered[end][1] - ordered[start][1] > HOUR) if (isNew(ordered[start++])) newInWindow--;
      const size = end - start + 1;
      const until = ordered[end][1] + L.brigadeHoldMs;
      if (
        until > input.now && size >= L.brigadeMinVotes &&
        newInWindow / size >= L.brigadeNewAccountShare &&
        // A post with wide support cannot be pushed down by adding new accounts to it.
        newInWindow / voters.size >= L.brigadeNewAccountShare && cusumBrigade([size], mean, stdev)
      ) flag(postId).brigade = { damping: L.brigadeDamping, until };
    }
  }

  // Ring: accounts that repeatedly upvote the same posts, mostly from the same authors.
  const byVoter = new Map<string, Set<string>>();
  for (const [postId, voters] of byPost) {
    for (const voterId of voters.keys()) {
      const posts = byVoter.get(voterId) ?? new Set<string>();
      posts.add(postId);
      byVoter.set(voterId, posts);
    }
  }
  const shared = new Map<string, number>();
  for (const [, voters] of byPost) {
    const ids = [...voters.keys()].filter((id) => (byVoter.get(id)?.size ?? 0) >= L.ringMinSharedPosts).sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}\n${ids[j]}`;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
  }
  const edges: { u1: string; u2: string; weight: number }[] = [];
  for (const [key, weight] of shared) {
    const [u1, u2] = key.split("\n");
    const union = byVoter.get(u1)!.size + byVoter.get(u2)!.size - weight;
    if (weight >= L.ringMinSharedPosts && weight / union >= L.ringMinJaccard) edges.push({ u1, u2, weight });
  }
  for (const { members } of detectRings(edges, L.ringMinMembers)) {
    const perAuthor = new Map<string, number>();
    let total = 0;
    for (const member of members) {
      for (const postId of byVoter.get(member)!) {
        const author = input.authorByPost.get(postId);
        if (!author) continue;
        perAuthor.set(author, (perAuthor.get(author) ?? 0) + 1);
        total++;
      }
    }
    const topTwo = [...perAuthor.values()].sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0);
    // Friends with broad taste vote across many authors; a ring feeds a few.
    if (!total || topTwo / total < L.ringTopAuthorShare) continue;
    for (const [postId, voters] of byPost) {
      const inRing = [...voters].filter(([id]) => members.has(id));
      if (inRing.length < 5 || inRing.length / voters.size < L.ringMinPostShare) continue;
      const until = Math.max(...inRing.map(([, at]) => at)) + L.ringHoldMs;
      if (until > input.now) flag(postId).ring = { damping: ringDampingFor(input, postId, members), until };
    }
  }
  return flags;
}

export interface DownvoteBurst { postId: string; burstVotes: number; newAccountShare: number; lastVoteAt: number }

/**
 * Downvote pile-ons by new accounts, for a moderator to look at. This never
 * changes a ranking: damping the target would do the attackers' work for them.
 */
export function detectDownvoteBursts(input: {
  downvotes: readonly CoordinationVote[];
  accountCreatedAt: ReadonlyMap<string, number>;
  now: number;
}): DownvoteBurst[] {
  const L = COORDINATION_LIMITS;
  const byPost = new Map<string, Map<string, number>>();
  for (const { postId, voterId, at } of input.downvotes) {
    if (!postId || !voterId || !Number.isFinite(at) || at > input.now) continue;
    const voters = byPost.get(postId) ?? new Map<string, number>();
    voters.set(voterId, Math.min(at, voters.get(voterId) ?? at));
    byPost.set(postId, voters);
  }
  const bursts: DownvoteBurst[] = [];
  for (const [postId, voters] of byPost) {
    const ordered = [...voters].sort((a, b) => a[1] - b[1]);
    let worst: DownvoteBurst | undefined;
    let start = 0;
    let fresh = 0;
    const isNew = ([voterId, at]: [string, number]) => {
      const created = input.accountCreatedAt.get(voterId);
      return created !== undefined && at - created < L.brigadeNewAccountDays * DAY;
    };
    for (let end = 0; end < ordered.length; end++) {
      if (isNew(ordered[end])) fresh++;
      while (ordered[end][1] - ordered[start][1] > HOUR) if (isNew(ordered[start++])) fresh--;
      const size = end - start + 1;
      const lastVoteAt = ordered[end][1];
      if (
        input.now - lastVoteAt < L.brigadeHoldMs && size >= L.brigadeMinVotes &&
        fresh / size >= L.brigadeNewAccountShare && size > (worst?.burstVotes ?? 0)
      ) worst = { postId, burstVotes: size, newAccountShare: fresh / size, lastVoteAt };
    }
    if (worst) bursts.push(worst);
  }
  return bursts.sort((a, b) => b.burstVotes - a.burstVotes || a.postId.localeCompare(b.postId));
}
