#!/usr/bin/env tsx
/**
 * Local reference benchmark comparing MindSpool's real ranking, allocation,
 * and resilience primitives against classic public algorithmic baselines.
 *
 * IMPORTANT: These baselines are mathematical reference implementations of
 * published classic formulas (chronological recency, Reddit-style Hot log
 * decay, Hacker News-style Gravity decay, un-weighted binary Wilson lower
 * bound, and greedy uncapped relevance). They are NOT proprietary live
 * algorithms or datasets from Reddit, Hacker News, Quora, X, or TikTok, and
 * no external network calls or real user data are used.
 *
 * Usage:
 *   npx tsx scripts/benchmark-competitors.ts
 */
import { performance } from "node:perf_hooks";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "../lib/tsrg/live-v1";
import { allocateSnapshot, interleaveSnapshot, type TsrgBucket } from "../lib/tsrg/snapshot-allocation";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");

type SimPost = {
  id: string;
  authorId: string;
  topicId: string;
  createdAt: number;
  commentCount: number;
  repostCount: number;
  ups: number;
  downs: number;
  votes: LiveTsrgVote[];
  /** Synthetic ground-truth flag used only for evaluating attack resistance. */
  isSpammer?: boolean;
  isNewCreator?: boolean;
};

type AlgoFn = (posts: SimPost[], followedTopics: Set<string>) => SimPost[];

// ── Public reference baselines (mathematical proxies only) ──────────────────
function chronoBaseline(posts: SimPost[]): SimPost[] {
  return [...posts].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

function redditHotProxy(posts: SimPost[]): SimPost[] {
  // Public classic Reddit Hot formula (epoch-relative log10 score + linear time)
  const EPOCH_MS = NOW - 30 * 24 * 3600_000;
  const scoreOf = (p: SimPost) => {
    const net = p.ups - p.downs;
    const order = Math.log10(Math.max(Math.abs(net), 1));
    const sign = net > 0 ? 1 : net < 0 ? -1 : 0;
    const seconds = (p.createdAt - EPOCH_MS) / 1000;
    return Number((sign * order + seconds / 45000).toFixed(7));
  };
  return [...posts].sort((a, b) => scoreOf(b) - scoreOf(a) || a.id.localeCompare(b.id));
}

function hnGravityProxy(posts: SimPost[]): SimPost[] {
  // Public classic Hacker News Gravity formula: (ups - 1) / (ageHours + 2)^1.8
  const scoreOf = (p: SimPost) => {
    const ageHours = Math.max(0, (NOW - p.createdAt) / 3600_000);
    return (p.ups - 1) / Math.pow(ageHours + 2, 1.8);
  };
  return [...posts].sort((a, b) => scoreOf(b) - scoreOf(a) || a.id.localeCompare(b.id));
}

function binaryWilsonProxy(posts: SimPost[]): SimPost[] {
  // Flat binary upvote/downvote Wilson lower bound (z=1.96), no tier weights, no diversity caps.
  const z = 1.96;
  const scoreOf = (p: SimPost) => {
    const n = p.ups + p.downs;
    if (n === 0) return 0;
    const phat = p.ups / n;
    return (phat + (z * z) / (2 * n) - z * Math.sqrt((phat * (1 - phat) + (z * z) / (4 * n)) / n)) / (1 + (z * z) / n);
  };
  return [...posts].sort((a, b) => scoreOf(b) - scoreOf(a) || a.id.localeCompare(b.id));
}

function greedyRelevanceProxy(posts: SimPost[], followedTopics: Set<string>): SimPost[] {
  const scoreOf = (p: SimPost) => (followedTopics.has(p.topicId) ? 1 : 0) * 100 + p.ups - p.downs;
  return [...posts].sort((a, b) => scoreOf(b) - scoreOf(a) || a.id.localeCompare(b.id));
}

function mindSpoolTsrg(posts: SimPost[], followedTopics: Set<string>): SimPost[] {
  const cands: LiveTsrgCandidate[] = posts.map((p) => ({
    id: p.id,
    authorId: p.authorId,
    topicId: p.topicId,
    createdAt: p.createdAt,
    commentCount: p.commentCount,
    repostCount: p.repostCount,
  }));
  const votes: LiveTsrgVote[] = posts.flatMap((p) => p.votes);
  const byId = new Map(posts.map((p) => [p.id, p]));
  return rankLiveTsrgWindow(cands, votes, followedTopics, NOW).map((r) => byId.get(r.id)!);
}

const algos: Array<[string, AlgoFn]> = [
  ["Chronological", chronoBaseline],
  ["RedditHotProxy", redditHotProxy],
  ["HNGravityProxy", hnGravityProxy],
  ["BinaryWilsonProxy", binaryWilsonProxy],
  ["GreedyRelevanceProxy", greedyRelevanceProxy],
  ["MindSpoolTSRG_v1", mindSpoolTsrg],
];

// ── Scenario builders ───────────────────────────────────────────────────────
function makeSpamFloodScenario(): { posts: SimPost[]; followed: Set<string> } {
  const posts: SimPost[] = [];
  // 1 spammer floods 20 fresh posts with 5 quick mouth-level agrees each
  for (let i = 0; i < 20; i++) {
    const id = `spam_${i}`;
    const votes: LiveTsrgVote[] = Array.from({ length: 5 }, (_, k) => ({
      postId: id,
      voterId: `bot_${k}`,
      direction: "agree",
      tier: "mouth",
    }));
    posts.push({
      id,
      authorId: "spammer",
      topicId: "tech",
      createdAt: NOW - i * 60_000,
      commentCount: 0,
      repostCount: 0,
      ups: 5,
      downs: 0,
      votes,
      isSpammer: true,
    });
  }
  // 30 honest diverse creators across 5 topics with moderate life/house evidence
  for (let i = 0; i < 30; i++) {
    const id = `honest_${i}`;
    const topic = `topic_${i % 5}`;
    const votes: LiveTsrgVote[] = [
      { postId: id, voterId: `h1_${i}`, direction: "agree", tier: i % 2 === 0 ? "life" : "house" },
      { postId: id, voterId: `h2_${i}`, direction: "agree", tier: "lunch" },
    ];
    posts.push({
      id,
      authorId: `creator_${i}`,
      topicId: topic,
      createdAt: NOW - (30 + i * 10) * 60_000,
      commentCount: 2,
      repostCount: 1,
      ups: 2,
      downs: 0,
      votes,
      isNewCreator: i >= 20,
    });
  }
  return { posts, followed: new Set(["tech", "topic_0"]) };
}

function makeBrigadeAndZeroVoteScenario(): { posts: SimPost[]; followed: Set<string> } {
  const posts: SimPost[] = [];
  // Target post hit by 8 dual-direction ambiguous voters + 2 honest agrees
  const ambId = "target_ambiguous";
  const ambVotes: LiveTsrgVote[] = [];
  for (let k = 0; k < 8; k++) {
    ambVotes.push({ postId: ambId, voterId: `dual_${k}`, direction: "agree", tier: "life" });
    ambVotes.push({ postId: ambId, voterId: `dual_${k}`, direction: "disagree", tier: "life" });
  }
  ambVotes.push({ postId: ambId, voterId: "real_1", direction: "agree", tier: "life" });
  posts.push({
    id: ambId,
    authorId: "author_amb",
    topicId: "policy",
    createdAt: NOW - 2 * 3600_000,
    commentCount: 4,
    repostCount: 1,
    ups: 9,
    downs: 8,
    votes: ambVotes,
  });

  // High-conviction honest post (3 Life agrees vs 0 disagrees)
  const goodId = "honest_high_conv";
  posts.push({
    id: goodId,
    authorId: "author_good",
    topicId: "policy",
    createdAt: NOW - 4 * 3600_000,
    commentCount: 3,
    repostCount: 2,
    ups: 3,
    downs: 0,
    votes: [
      { postId: goodId, voterId: "g1", direction: "agree", tier: "life" },
      { postId: goodId, voterId: "g2", direction: "agree", tier: "life" },
      { postId: goodId, voterId: "g3", direction: "agree", tier: "life" },
    ],
  });

  // 10 brand-new creators with 0 votes (cold-start survival test)
  for (let i = 0; i < 10; i++) {
    posts.push({
      id: `new_${i}`,
      authorId: `new_author_${i}`,
      topicId: `topic_${i % 4}`,
      createdAt: NOW - (1 + i) * 3600_000,
      commentCount: 0,
      repostCount: 0,
      ups: 0,
      downs: 0,
      votes: [],
      isNewCreator: true,
    });
  }

  // 10 weak mouth-only hype posts (10 mouth upvotes, 0 real stake)
  for (let i = 0; i < 10; i++) {
    const id = `hype_${i}`;
    posts.push({
      id,
      authorId: `hype_author_${i}`,
      topicId: "policy",
      createdAt: NOW - 30 * 60_000,
      commentCount: 0,
      repostCount: 0,
      ups: 10,
      downs: 0,
      votes: Array.from({ length: 10 }, (_, k) => ({
        postId: id,
        voterId: `m_${i}_${k}`,
        direction: "agree",
        tier: "mouth",
      })),
    });
  }

  return { posts, followed: new Set(["policy"]) };
}

function makeLatencyDataset(size: number): { posts: SimPost[]; followed: Set<string> } {
  const posts: SimPost[] = Array.from({ length: size }, (_, i) => {
    const id = `p_${i}`;
    const votes: LiveTsrgVote[] = [
      { postId: id, voterId: `v_${i}_1`, direction: "agree", tier: i % 4 === 0 ? "life" : "lunch" },
      { postId: id, voterId: `v_${i}_2`, direction: i % 5 === 0 ? "disagree" : "agree", tier: "house" },
    ];
    return {
      id,
      authorId: `author_${i % 8}`,
      topicId: `topic_${i % 5}`,
      createdAt: NOW - i * 60_000,
      commentCount: i % 20,
      repostCount: i % 10,
      ups: i % 5 === 0 ? 1 : 2,
      downs: i % 5 === 0 ? 1 : 0,
      votes,
    };
  });
  return { posts, followed: new Set(["topic_0", "topic_1"]) };
}

// ── Run benchmarks ──────────────────────────────────────────────────────────
const flood = makeSpamFloodScenario();
const brigade = makeBrigadeAndZeroVoteScenario();

const spamResults = algos.map(([name, fn]) => {
  const top10 = fn(flood.posts, flood.followed).slice(0, 10);
  const spammerSlots = top10.filter((p) => p.isSpammer).length;
  const distinctAuthors = new Set(top10.map((p) => p.authorId)).size;
  const distinctTopics = new Set(top10.map((p) => p.topicId)).size;
  return { name, spammerSlotsInTop10: spammerSlots, distinctAuthors, distinctTopics };
});

const brigadeResults = algos.map(([name, fn]) => {
  const ranked = fn(brigade.posts, brigade.followed);
  const top10 = ranked.slice(0, 10);
  const goodRank = ranked.findIndex((p) => p.id === "honest_high_conv") + 1;
  const hypeInTop10 = top10.filter((p) => p.id.startsWith("hype_")).length;
  const newCreatorInTop10 = top10.filter((p) => p.isNewCreator).length;
  const ambRank = ranked.findIndex((p) => p.id === "target_ambiguous") + 1;
  return { name, honestHighConvRank: goodRank, mouthHypeInTop10: hypeInTop10, newCreatorInTop10, ambiguousTargetRank: ambRank };
});

// Snapshot allocator page-1 bucket visibility check (100-item snapshot)
const pools: Record<TsrgBucket, Array<{ id: string }>> = {
  top: Array.from({ length: 100 }, (_, i) => ({ id: `t_${i}` })),
  rising: Array.from({ length: 30 }, (_, i) => ({ id: `r_${i}` })),
  fairness: Array.from({ length: 20 }, (_, i) => ({ id: `f_${i}` })),
  discovery: Array.from({ length: 10 }, (_, i) => ({ id: `d_${i}` })),
};
const snap = allocateSnapshot(pools, 100);
const page1Buckets = snap.slice(0, 20).reduce<Record<string, number>>((acc, row) => {
  acc[row.bucket] = (acc[row.bucket] ?? 0) + 1;
  return acc;
}, {});
const interleavedSnap = interleaveSnapshot(snap);
const interleavedPage1Buckets = interleavedSnap.slice(0, 20).reduce<Record<string, number>>((acc, row) => {
  acc[row.bucket] = (acc[row.bucket] ?? 0) + 1;
  return acc;
}, {});

// Latency benchmark across N=100, N=500, N=1000
const latencySizes = [100, 500, 1000];
const latencyTable: Record<string, Record<string, number>> = {};
for (const size of latencySizes) {
  const ds = makeLatencyDataset(size);
  const row: Record<string, number> = {};
  for (const [name, fn] of algos) {
    const runs = size === 1000 ? 5 : 20;
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) fn(ds.posts, ds.followed);
    row[name] = Number(((performance.now() - t0) / runs).toFixed(3));
  }
  latencyTable[`n=${size}`] = row;
}

// Weakness detection flags
const weaknesses: string[] = [];
const tsrg1000 = latencyTable["n=1000"].MindSpoolTSRG_v1;
const hot1000 = latencyTable["n=1000"].RedditHotProxy;
if (tsrg1000 > hot1000 * 5) {
  weaknesses.push(
    `LATENCY_AT_1000: MindSpoolTSRG_v1 takes ${tsrg1000}ms vs RedditHotProxy ${hot1000}ms (${(tsrg1000 / hot1000).toFixed(1)}x slower) because live-v1 diversification scans recent slices with .filter() inside findIndex.`,
  );
}
if ((page1Buckets.rising ?? 0) === 0 && (page1Buckets.fairness ?? 0) === 0 && (page1Buckets.discovery ?? 0) === 0) {
  weaknesses.push(
    `PAGE1_GROUPED_TAIL: allocateSnapshot() returns all 70 'top' slots before any 'rising'/'fairness'/'discovery' slot — page 1 (first 20 slots) has ${JSON.stringify(page1Buckets)}.`,
  );
}
const tsrgSpam = spamResults.find((r) => r.name === "MindSpoolTSRG_v1")!;
if (tsrgSpam.spammerSlotsInTop10 > 2) {
  weaknesses.push(`SPAMMER_EXPOSURE: MindSpoolTSRG_v1 allowed ${tsrgSpam.spammerSlotsInTop10} spammer slots in top 10.`);
}

console.log(JSON.stringify({
  disclaimer: "Local benchmark against classic public algorithmic proxies only — NOT proprietary Reddit/HN/Quora/X/TikTok algorithms or live traffic data.",
  spamFloodTop10: spamResults,
  brigadeAndColdStart: brigadeResults,
  snapshotPage1Buckets: page1Buckets,
  interleavedPage1Buckets,
  avgLatencyMs: latencyTable,
  weaknesses,
}, null, 2));
