#!/usr/bin/env tsx
/**
 * Comprehensive 30,000-user synthetic simulation & fault-finding harness.
 *
 * Runs locally with zero network access and zero writes to any Supabase project.
 * These are synthetic user profiles and adversarial edge-case inputs designed
 * to stress-test invariants, security boundaries, performance, memory usage,
 * and failure modes — NOT real human users or market reviews.
 *
 * Usage:
 *   npx tsx scripts/simulate-30k-users.ts
 */
import { performance } from "node:perf_hooks";
import { buildOfflineFeed, diversifyOffline, type FeedCandidate } from "../lib/tsrg/feed-pipeline";
import { estimateWeightedAgreement, type AgreementTier } from "../lib/tsrg/weighted-agreement";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "../lib/tsrg/live-v1";
import { buildCommentTree } from "../lib/comment-tree";
import { togglePostReaction } from "../lib/post-votes";
import { validateBrain } from "../lib/brain-validator";
import { computeMergePlan, type MergeStrategy } from "../lib/branch-merge";
import { safeHref } from "../lib/safe-href";
import { countSourceLinks } from "../lib/source-links";
import { isFeedCursor, isFeedCursorTimestamp } from "../lib/feed-cursor";
import { computeCategoryStats, computeCompletionRate } from "../lib/mission-stats";
import { getRoomRole, getRoomVisibility } from "../lib/room-logic";
import { actionKey, enqueueAction, reconcileSyncBatch, type QueuedAction } from "../lib/offline-sync";
import { MetricsRegistry, routeLabel } from "../api-server/src/lib/latency-metrics";
import {
  cleanPostgRESTEqualityValue,
  escapePostgRESTLikePattern,
  validateSlug,
  validateUuid,
} from "../api-server/src/lib/validators";
import { decodeTsrgCursor, encodeTsrgCursor } from "../api-server/src/lib/tsrg-cursor";
import type { Brain, Comment, Node as BrainNode, Post } from "../lib/types";

const USERS = 30_000;

interface Finding {
  severity: "critical" | "high" | "medium" | "low";
  suite: string;
  code: string;
  summary: string;
  count: number;
  examples: string[];
}

const findings: Finding[] = [];
const findingMap = new Map<string, Finding>();

function recordFinding(
  severity: Finding["severity"],
  suite: string,
  code: string,
  summary: string,
  example?: string,
) {
  const key = `${suite}:${code}`;
  let existing = findingMap.get(key);
  if (!existing) {
    existing = { severity, suite, code, summary, count: 0, examples: [] };
    findingMap.set(key, existing);
    findings.push(existing);
  }
  existing.count += 1;
  if (example !== undefined && existing.examples.length < 3 && !existing.examples.includes(example)) {
    existing.examples.push(example);
  }
}

function pct(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const rng = makeRng(20261219);
const suiteMetrics: Record<string, Record<string, unknown>> = {};

// ── Suite 1: TSRG Offline Feed & Diversification (30,000 users) ────────────
{
  const started = performance.now();
  const posts = Array.from({ length: 80 }, (_, i) => ({
    id: `post-${String(i).padStart(3, "0")}`,
    topic: `topic-${Math.floor(i / 8)}`,
    author: `author-${i}`,
    source: `source-${Math.floor(i / 2) % 4}`,
    group: i % 2,
    quality: 0.2 + ((Math.floor(i / 2) * 37) % 75) / 100,
  }));
  const latencies: number[] = [];
  const groups = [0, 0];
  let totalQuality = 0;
  let totalRelevance = 0;
  let errors = 0;
  let coldTopics = 0;
  let coldUsers = 0;
  let matureTopics = 0;
  let matureUsers = 0;
  let duplicateIdCaught = 0;
  let badModelFallbackOk = 0;

  for (let user = 0; user < USERS; user++) {
    const cold = user % 2 === 0;
    const preferred = Math.floor(user / 2) % 10;
    const candidates: FeedCandidate[] = posts.map((post) => ({
      id: post.id,
      topic: post.topic,
      author: post.author,
      source: post.source,
      signals: {
        quality: post.quality,
        relevance: cold ? 0.5 : post.topic === `topic-${preferred}` ? 1 : 0.2,
      },
    }));

    const t0 = performance.now();
    try {
      const ranked = buildOfflineFeed(candidates, {
        seed: user,
        rules: (c) => 0.45 * c.signals.quality + 0.55 * c.signals.relevance,
        model: user % 1000 === 0 ? () => { throw new Error("boom"); } : undefined,
        modelWeight: user % 1000 === 0 ? 0.5 : 0,
      });
      if (user % 1000 === 0) badModelFallbackOk += 1;
      const feed = diversifyOffline(ranked, { windowSize: 10, author: 1, topic: 3, source: 4 }).slice(0, 10);
      latencies.push(performance.now() - t0);
      if (feed.length !== 10 || new Set(feed.map((p) => p.id)).size !== 10) {
        recordFinding("high", "tsrg-offline", "INVALID_FEED_SLOTS", "Feed did not produce 10 unique slots");
      }
      for (const c of feed) {
        const post = posts[Number(c.id.slice(5))];
        totalQuality += c.signals.quality;
        totalRelevance += c.signals.relevance;
        groups[post.group] += 1;
      }
      const distinctTopics = new Set(feed.map((c) => c.topic)).size;
      if (cold) {
        coldTopics += distinctTopics;
        coldUsers += 1;
      } else {
        matureTopics += distinctTopics;
        matureUsers += 1;
      }
    } catch (e) {
      errors += 1;
      recordFinding("high", "tsrg-offline", "RANK_ERROR", "Unexpected ranking error", String(e));
    }

    if (user < 10) {
      try {
        buildOfflineFeed([...candidates, candidates[0]], { seed: user, rules: () => 0.5 });
        recordFinding("high", "tsrg-offline", "DUP_ID_ACCEPTED", "Duplicate candidate ID was not rejected");
      } catch {
        duplicateIdCaught += 1;
      }
    }
  }

  // Test non-finite or extreme scores from rules
  try {
    buildOfflineFeed(
      [{ id: "a", topic: "t", author: "u", source: "s", signals: { quality: 0.5, relevance: 0.5 } }],
      { seed: 1, rules: () => Number.NaN },
    );
    recordFinding("high", "tsrg-offline", "NAN_RULE_ACCEPTED", "NaN rule score accepted");
  } catch { /* expected */ }

  // Exposure check
  const totalExp = groups[0] + groups[1];
  const skew = Math.abs(groups[0] - groups[1]) / totalExp;
  if (skew > 0.02) {
    recordFinding("medium", "tsrg-offline", "TIE_EXPOSURE_SKEW", "Matched group exposure skew exceeded 2%", `A=${groups[0]} B=${groups[1]} skew=${(skew * 100).toFixed(2)}%`);
  }

  // Quadratic stress check on diversifyOffline with 1,000 items
  const bigCandidates: FeedCandidate[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `big-${i}`,
    topic: `t-${i % 2}`,
    author: `a-${i % 2}`,
    source: `s-${i % 2}`,
    signals: { quality: 0.5, relevance: 0.5 },
  }));
  const dt0 = performance.now();
  diversifyOffline(bigCandidates, { windowSize: 10, author: 1, topic: 3, source: 4 });
  const bigDivMs = performance.now() - dt0;
  if (bigDivMs > 50) {
    recordFinding("medium", "tsrg-offline", "DIVERSIFY_QUADRATIC_SLOW", "diversifyOffline slow on 1000 candidates", `${bigDivMs.toFixed(1)}ms`);
  }

  suiteMetrics.tsrgOffline = {
    users: USERS,
    errors,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
    p50Ms: Number(pct(latencies, 50).toFixed(3)),
    p95Ms: Number(pct(latencies, 95).toFixed(3)),
    p99Ms: Number(pct(latencies, 99).toFixed(3)),
    meanQuality: Number((totalQuality / (USERS * 10)).toFixed(4)),
    meanRelevance: Number((totalRelevance / (USERS * 10)).toFixed(4)),
    coldMeanDistinctTopics: Number((coldTopics / coldUsers).toFixed(2)),
    matureMeanDistinctTopics: Number((matureTopics / matureUsers).toFixed(2)),
    exposureByGroup: groups,
    exposureSkewPct: Number((skew * 100).toFixed(4)),
    badModelFallbackOk,
    duplicateIdCaught,
    diversify1000Ms: Number(bigDivMs.toFixed(2)),
  };
}

// ── Suite 2: Weighted Agreement & Live TSRG v1 (30,000 users) ──────────────
{
  const started = performance.now();
  const tiers: AgreementTier[] = ["mouth", "lunch", "house", "life"];
  let agreementChecks = 0;
  let liveChecks = 0;
  let nullReturns = 0;
  const latencies: number[] = [];

  for (let user = 0; user < USERS; user++) {
    const nVotes = 1 + (user % 8);
    const votes = Array.from({ length: nVotes }, (_, i) => ({
      voterId: `v-${user}-${i}`,
      direction: ((user + i) % 3 === 0 ? "disagree" : "agree") as "agree" | "disagree",
      tier: tiers[(user + i * 3) % 4],
      trust: 0.1 + ((user + i * 17) % 91) / 100,
    }));
    const t0 = performance.now();
    const est = estimateWeightedAgreement(votes);
    latencies.push(performance.now() - t0);
    agreementChecks += 1;
    if (est === null) {
      nullReturns += 1;
      const nonMouth = votes.some((v) => v.tier !== "mouth");
      if (nonMouth) {
        recordFinding("high", "weighted-agreement", "UNEXPECTED_NULL", "Non-mouth votes returned null");
      }
    } else {
      if (
        !Number.isFinite(est.lowerBound) ||
        !Number.isFinite(est.wilsonAdjustedShare) ||
        !Number.isFinite(est.weightedShare) ||
        est.lowerBound < 0 || est.lowerBound > 1 ||
        est.wilsonAdjustedShare < 0 || est.wilsonAdjustedShare > 1 ||
        est.weightedShare < 0 || est.weightedShare > 1 ||
        est.lowerBound > est.wilsonAdjustedShare + 1e-12
      ) {
        recordFinding("high", "weighted-agreement", "INVARIANT_VIOLATION", "Agreement bounds violated", JSON.stringify(est));
      }
      // Monotonicity check: adding an agreeing life vote must not lower lowerBound
      const boosted = estimateWeightedAgreement([
        ...votes,
        { voterId: `boost-${user}`, direction: "agree", tier: "life", trust: 1 },
      ]);
      if (!boosted || boosted.lowerBound + 1e-12 < est.lowerBound) {
        recordFinding("high", "weighted-agreement", "NON_MONOTONIC", "Adding agreeing life vote lowered lowerBound");
      }
    }

    // Live v1 window check on 10% of users (3,000 full 12-post windows)
    if (user % 10 === 0) {
      const now = 1_760_000_000_000 + user * 1000;
      const cands: LiveTsrgCandidate[] = Array.from({ length: 12 }, (_, i) => ({
        id: `p_${user}_${i}`,
        authorId: `u_${i % 4}`,
        topicId: `t_${i % 3}`,
        createdAt: now - i * 3600_000,
        commentCount: i * 2,
        repostCount: i,
        brigadeDamping: i === 5 ? 0.5 : 1,
        brigadeUntil: i === 5 ? now + 60_000 : null,
      }));
      const lVotes: LiveTsrgVote[] = [
        { postId: cands[0].id, voterId: "v1", direction: "agree", tier: "life" },
        { postId: cands[0].id, voterId: "v1", direction: "disagree", tier: "life" }, // ambiguous dual-direction
        { postId: cands[1].id, voterId: "v2", direction: "agree", tier: "house" },
      ];
      const ranked = rankLiveTsrgWindow(cands, lVotes, new Set(["t_0"]), now);
      liveChecks += 1;
      const p0 = ranked.find((r) => r.id === cands[0].id);
      if (!p0 || p0.ambiguousVoteCount !== 2 || p0.explicitVoteCount !== 0) {
        recordFinding("high", "tsrg-live-v1", "AMBIGUOUS_VOTE_LEAK", "Dual-direction voter was not excluded", JSON.stringify(p0));
      }
    }
  }

  // Test tiny dampening (underflow / overflow edge)
  for (const damp of [1e-100, 1e-200, 1e-308, Number.MIN_VALUE]) {
    try {
      const res = estimateWeightedAgreement(
        [{ voterId: "v1", direction: "agree", tier: "lunch", trust: 0.1 }],
        damp,
      );
      if (res && (!Number.isFinite(res.wilsonAdjustedShare) || !Number.isFinite(res.lowerBound))) {
        recordFinding("medium", "weighted-agreement", "TINY_DAMPENING_NAN", "Tiny dampening produced non-finite output", `damp=${damp}`);
      }
    } catch (e) {
      // Throwing RangeError is acceptable fail-closed behavior; record only if not RangeError
      if (!(e instanceof RangeError)) {
        recordFinding("medium", "weighted-agreement", "TINY_DAMPENING_ERROR", "Unexpected error on tiny dampening", `${damp}: ${String(e)}`);
      }
    }
  }

  // Test live-v1 with brigadeDamping=0 and expired brigadeUntil
  try {
    const now = 1_760_000_000_000;
    const res = rankLiveTsrgWindow(
      [{ id: "p1", authorId: "u1", topicId: "t1", createdAt: now - 1000, commentCount: 0, repostCount: 0, brigadeDamping: 0, brigadeUntil: now + 10000 }],
      [],
      new Set(["t1"]),
      now,
    );
    if (!Number.isFinite(res[0].rankingScore)) {
      recordFinding("high", "tsrg-live-v1", "ZERO_DAMPING_NAN", "brigadeDamping=0 produced non-finite rankingScore");
    }
  } catch (e) {
    recordFinding("medium", "tsrg-live-v1", "ZERO_DAMPING_THROW", "brigadeDamping=0 threw", String(e));
  }

  suiteMetrics.weightedAgreementAndLive = {
    agreementChecks,
    nullReturns,
    liveChecks,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
    p50Ms: Number(pct(latencies, 50).toFixed(4)),
    p95Ms: Number(pct(latencies, 95).toFixed(4)),
    p99Ms: Number(pct(latencies, 99).toFixed(4)),
  };
}

// ── Suite 3: Comment Tree Building (30,000 user threads) ───────────────────
{
  const started = performance.now();
  let totalDropped = 0;
  let totalTrees = 0;
  let stackOverflows = 0;
  const countNodes = (nodes: ReturnType<typeof buildCommentTree>): number => {
    let total = 0;
    const stack = [...nodes];
    while (stack.length) {
      const n = stack.pop()!;
      total += 1;
      for (const c of n.children) stack.push(c);
    }
    return total;
  };

  for (let user = 0; user < USERS; user++) {
    const baseTime = 1_760_000_000_000 + user;
    const mk = (id: string, parentId?: string, isPinned = false, offset = 0): Comment => ({
      id,
      postId: `post-${user}`,
      authorId: `author-${user}`,
      authorName: "Test",
      content: `comment ${id}`,
      parentId,
      createdAt: baseTime + offset,
      upvotes: 0,
      downvotes: 0,
      userVotes: {},
      isPinned,
    });

    let comments: Comment[];
    if (user % 100 === 0) {
      // Self-referencing comment (corrupted parent pointer)
      comments = [mk("c1", "c1"), mk("c2", undefined)];
    } else if (user % 100 === 1) {
      // Mutual 2-node cycle
      comments = [mk("a", "b"), mk("b", "a"), mk("root")];
    } else if (user % 100 === 2) {
      // 3-node cycle
      comments = [mk("a", "b"), mk("b", "c"), mk("c", "a")];
    } else if (user % 100 === 3) {
      // Orphaned reply (parent outside page)
      comments = [mk("orphan", "missing-parent"), mk("root")];
    } else {
      // Normal nested thread with pinned root
      comments = [
        mk("r1", undefined, false, 1),
        mk("r2", undefined, true, 0),
        mk("c1", "r1", false, 2),
        mk("c2", "c1", false, 3),
        mk("c3", "r2", false, 4),
      ];
    }

    const tree = buildCommentTree(comments);
    totalTrees += 1;
    const rendered = countNodes(tree);
    if (rendered < comments.length) {
      const dropped = comments.length - rendered;
      totalDropped += dropped;
      const scenario = user % 100 === 0 ? "self-cycle" : user % 100 === 1 ? "2-node-cycle" : user % 100 === 2 ? "3-node-cycle" : "other";
      recordFinding(
        "high",
        "comment-tree",
        `CYCLE_DROPPED_${scenario.toUpperCase()}`,
        `buildCommentTree silently dropped comments in a ${scenario}`,
        `expected=${comments.length} got=${rendered} (user=${user})`,
      );
    }
    if (user % 100 === 3) {
      const orphan = tree.find((n) => n.id === "orphan");
      if (!orphan?.isOrphanedReply) {
        recordFinding("medium", "comment-tree", "ORPHAN_FLAG_MISSING", "Orphaned reply missing isOrphanedReply=true");
      }
    }
  }

  // Deep chain stress test (15,000 nested replies)
  for (const depth of [1000, 5000, 15000]) {
    const deep: Comment[] = [];
    for (let i = 0; i < depth; i++) {
      deep.push({
        id: `d-${i}`,
        postId: "deep-post",
        authorId: "u",
        authorName: "U",
        content: "hi",
        parentId: i === 0 ? undefined : `d-${i - 1}`,
        createdAt: i,
        upvotes: 0,
        downvotes: 0,
        userVotes: {},
      });
    }
    try {
      buildCommentTree(deep);
    } catch (e) {
      stackOverflows += 1;
      recordFinding(
        "high",
        "comment-tree",
        "DEEP_THREAD_STACK_OVERFLOW",
        "buildCommentTree crashed with stack overflow on deeply nested thread",
        `depth=${depth}: ${String(e)}`,
      );
    }
  }

  suiteMetrics.commentTree = {
    totalTrees,
    totalDropped,
    stackOverflows,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 4: Post Reactions & Votes (30,000 interactions) ──────────────────
{
  const started = performance.now();
  let prototypeHits = 0;

  const basePost = (overrides: Partial<Post> = {}): Post => ({
    id: "p-1",
    topicId: "engineering",
    authorId: "a-1",
    authorName: "Author",
    content: "hello",
    postType: "post",
    createdAt: 1_760_000_000_000,
    reactions: { upvote: 0, downvote: 0 },
    userReactions: {},
    commentCount: 0,
    repostCount: 0,
    ...overrides,
  });

  // 30,000 sequential interactions across posts/users
  let p = basePost();
  for (let user = 0; user < USERS; user++) {
    const uid = `u-${user % 500}`;
    const action = user % 5 === 0 ? "downvote" : user % 5 === 4 ? "repost" : "upvote";
    const res = togglePostReaction(p, action, uid);
    p = res.post;
    const up = p.reactions.upvote ?? 0;
    const down = p.reactions.downvote ?? 0;
    const rep = p.reactions.repost ?? 0;
    if (up < 0 || down < 0 || rep < 0 || !Number.isFinite(up) || !Number.isFinite(down) || !Number.isFinite(rep)) {
      recordFinding("high", "post-votes", "NEGATIVE_OR_NAN_COUNT", "Reaction count went negative or NaN", JSON.stringify(p.reactions));
    }
    // Mutual exclusion invariant
    const upSet = new Set(p.userReactions?.upvote ?? []);
    const downSet = new Set(p.userReactions?.downvote ?? []);
    if (upSet.has(uid) && downSet.has(uid)) {
      recordFinding("high", "post-votes", "DUAL_VOTE_INVARIANT", "User simultaneously in upvote and downvote");
    }
  }

  // Adversarial cases: duplicate user in custom reaction array
  {
    const dup = basePost({
      reactions: { upvote: 0, downvote: 0, repost: 2 },
      userReactions: { repost: ["u1", "u1"] },
    });
    const r = togglePostReaction(dup, "repost", "u1");
    if ((r.post.userReactions?.repost ?? []).includes("u1")) {
      recordFinding(
        "medium",
        "post-votes",
        "CUSTOM_REACTION_DUP_USER",
        "Toggling off a custom reaction with duplicate entries leaves the user still listed",
        `remaining=${JSON.stringify(r.post.userReactions?.repost)} count=${r.post.reactions.repost}`,
      );
    }
  }

  // Adversarial cases: prototype keys as reactionType
  for (const badKey of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
    try {
      const r = togglePostReaction(basePost(), badKey, "u1");
      if (badKey === "__proto__" || badKey === "constructor") {
        // Must be safely rejected as a no-op without adding an own property or crashing.
        if (r.active || Object.prototype.hasOwnProperty.call(r.post.reactions, badKey)) {
          prototypeHits += 1;
          recordFinding("high", "post-votes", "PROTOTYPE_KEY_ACCEPTED", "Dangerous prototype key was accepted", badKey);
        }
      } else if (
        !Object.prototype.hasOwnProperty.call(r.post.reactions, badKey) ||
        typeof r.post.reactions[badKey] !== "number" ||
        !Object.prototype.hasOwnProperty.call(r.post.userReactions ?? {}, badKey) ||
        !Array.isArray(r.post.userReactions?.[badKey])
      ) {
        prototypeHits += 1;
        recordFinding(
          "high",
          "post-votes",
          "PROTOTYPE_KEY_CORRUPTION",
          "Object.prototype key corrupted reaction count or userReactions",
          `key=${badKey} count=${String(r.post.reactions[badKey])} usersType=${typeof r.post.userReactions?.[badKey]}`,
        );
      }
    } catch (e) {
      prototypeHits += 1;
      recordFinding(
        "high",
        "post-votes",
        "PROTOTYPE_KEY_THROW",
        "Object.prototype key crashed togglePostReaction",
        `key=${badKey}: ${String(e)}`,
      );
    }
  }

  // Adversarial: legacy NaN or negative upvote count
  {
    const weird = basePost({
      reactions: { upvote: -5, downvote: Number.NaN },
      userReactions: {},
    });
    const r = togglePostReaction(weird, "upvote", "u1");
    if (!Number.isFinite(r.post.reactions.upvote) || !Number.isFinite(r.post.reactions.downvote) || r.post.reactions.upvote < 0 || r.post.reactions.downvote < 0) {
      recordFinding("medium", "post-votes", "LEGACY_NAN_NEG_PROPAGATED", "NaN/negative legacy reaction counts propagated", JSON.stringify(r.post.reactions));
    }
  }

  suiteMetrics.postVotes = {
    interactions: USERS,
    finalUpvotes: p.reactions.upvote,
    finalDownvotes: p.reactions.downvote,
    finalReposts: p.reactions.repost,
    prototypeHits,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 5: Brain Validator & Branch Merge (30,000 ops) ───────────────────
{
  const started = performance.now();
  let negativeMergeStats = 0;
  let selfProvenanceAfterMerge = 0;
  let dupMergedNodeIds = 0;
  let validatorOverflows = 0;

  const mkBrain = (id: string, root: string | null): Brain => ({
    id,
    title: "Test Brain",
    category: "test",
    description: "",
    root_node_id: root,
    is_public: false,
    created_at: 1_760_000_000_000,
  });

  const mkNode = (id: string, overrides: Partial<BrainNode> = {}): BrainNode => ({
    id,
    brain_id: "b1",
    node_type: "question",
    question_text: `Q ${id}?`,
    result_text: null,
    if_true_node_id: null,
    if_false_node_id: null,
    order_index: 0,
    ...overrides,
  });

  const strategies: MergeStrategy[] = ["squash", "merge-commits", "rebase"];
  for (let user = 0; user < USERS; user++) {
    const strategy = strategies[user % 3];
    const mainNodes: BrainNode[] = [
      mkNode("m1", { if_true_node_id: "o1", if_false_node_id: "o1" }),
      mkNode("o1", { node_type: "outcome", question_text: null, result_text: "Done" }),
    ];

    let branchNodes: BrainNode[];
    if (user % 100 === 0) {
      // Multiple branch nodes forked from the same main node (e.g. duplicate/split)
      branchNodes = [
        mkNode("b1", { branch_id: "br1", forked_from_node_id: "m1", if_true_node_id: "b3", if_false_node_id: "b3" }),
        mkNode("b2", { branch_id: "br1", forked_from_node_id: "m1", if_true_node_id: "b3", if_false_node_id: "b3" }),
        mkNode("b3", { branch_id: "br1", forked_from_node_id: "m1", node_type: "outcome", question_text: null, result_text: "Split" }),
      ];
    } else if (user % 100 === 1) {
      // Branch node with colliding ID (no provenance)
      branchNodes = [
        mkNode("m1", { branch_id: "br1", question_text: "Replaced without provenance?" }),
      ];
    } else {
      branchNodes = [
        mkNode("b1", { branch_id: "br1", forked_from_node_id: "m1", question_text: "Updated?", if_true_node_id: "b2", if_false_node_id: "b2" }),
        mkNode("b2", { branch_id: "br1", node_type: "outcome", question_text: null, result_text: "New outcome" }),
      ];
    }

    const plan = computeMergePlan(mainNodes, branchNodes, strategy);
    if (plan.kept < 0 || plan.added < 0 || plan.updated < 0 || plan.matched < 0) {
      negativeMergeStats += 1;
      recordFinding(
        "medium",
        "branch-merge",
        "NEGATIVE_MERGE_STAT",
        `computeMergePlan(${strategy}) returned negative count`,
        `kept=${plan.kept} added=${plan.added} updated=${plan.updated} matched=${plan.matched}`,
      );
    }
    const mergedIds = plan.nodes.map((n) => n.id);
    if (new Set(mergedIds).size !== mergedIds.length) {
      dupMergedNodeIds += 1;
      recordFinding(
        "high",
        "branch-merge",
        "DUPLICATE_NODE_ID_AFTER_MERGE",
        `computeMergePlan(${strategy}) produced duplicate node IDs`,
        `ids=${JSON.stringify(mergedIds)}`,
      );
    }
    for (const n of plan.nodes) {
      if (n.forked_from_node_id && n.forked_from_node_id === n.id) {
        selfProvenanceAfterMerge += 1;
        recordFinding(
          "low",
          "branch-merge",
          "SELF_PROVENANCE_AFTER_MERGE",
          `Merged node retains forked_from_node_id pointing to itself`,
          `id=${n.id} strategy=${strategy}`,
        );
      }
    }

    if (user % 10 === 0) {
      validateBrain(mkBrain("b1", plan.nodes[0]?.id ?? null), plan.nodes);
    }
  }

  // Deep brain graph stack overflow check
  for (const depth of [2000, 10000, 15000]) {
    const nodes: BrainNode[] = [];
    for (let i = 0; i < depth; i++) {
      if (i === depth - 1) {
        nodes.push(mkNode(`n-${i}`, { node_type: "outcome", question_text: null, result_text: "End" }));
      } else {
        nodes.push(mkNode(`n-${i}`, { if_true_node_id: `n-${i + 1}`, if_false_node_id: `n-${i + 1}` }));
      }
    }
    try {
      validateBrain(mkBrain("deep", "n-0"), nodes);
    } catch (e) {
      validatorOverflows += 1;
      recordFinding(
        "high",
        "brain-validator",
        "DEEP_GRAPH_STACK_OVERFLOW",
        "validateBrain crashed with stack overflow on deeply nested graph",
        `depth=${depth}: ${String(e)}`,
      );
    }
  }

  suiteMetrics.brainAndMerge = {
    merges: USERS,
    negativeMergeStats,
    dupMergedNodeIds,
    selfProvenanceAfterMerge,
    validatorOverflows,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 6: Offline Sync Queue (30,000 ops) ───────────────────────────────
{
  const started = performance.now();
  let queue: QueuedAction[] = [];
  let collisionCount = 0;
  let heldDropCount = 0;

  for (let user = 0; user < USERS; user++) {
    const owner = `owner-${user % 20}`;
    const next = enqueueAction(queue.slice(-50), {
      type: user % 2 === 0 ? "post_reaction" : "create_post",
      ownerId: owner,
      payload: { postId: `p-${user % 5}`, reactionType: "upvote" },
    });
    const ids = next.map((a) => a.id);
    if (new Set(ids).size !== ids.length) collisionCount += 1;
    if (next.length !== Math.min(queue.length, 50) + 1) {
      heldDropCount += 1;
      recordFinding("high", "offline-sync", "HELD_ACTION_DROPPED", "Held action was silently coalesced/dropped");
    }
    // Check actionKey determinism
    const k = actionKey(next[next.length - 1]);
    if (!k.includes(owner)) {
      recordFinding("high", "offline-sync", "ACTION_KEY_MISSING_OWNER", "actionKey omitted owner scope", k);
    }
    // Reconcile batch simulation
    if (user % 100 === 0 && next.length >= 2) {
      const reconciled = reconcileSyncBatch(next, [next[0].id], [], []);
      if (reconciled.some((a) => a.id === next[0].id)) {
        recordFinding("high", "offline-sync", "COMPLETED_NOT_REMOVED", "reconcileSyncBatch failed to remove completed action");
      }
    }
    queue = next;
  }

  // Test non-JSON-serializable payload (circular ref) in actionKey
  try {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const circularKey = actionKey({ type: "add_comment", ownerId: "u1", payload: circular });
    if (!circularKey.includes("[Circular]")) {
      recordFinding("medium", "offline-sync", "ACTION_KEY_CIRCULAR_BAD", "actionKey did not mark circular payload safely", circularKey);
    }
  } catch (e) {
    recordFinding("low", "offline-sync", "ACTION_KEY_CIRCULAR_THROW", "actionKey throws on circular payload", String(e));
  }

  suiteMetrics.offlineSync = {
    ops: USERS,
    collisionCount,
    heldDropCount,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 7: Security, URL, Cursor & Validators (30,000 adversarial inputs) ─
{
  const started = performance.now();
  const secret = "0123456789abcdef0123456789abcdef0123456789abcdef";

  const badUuids = [
    "------------------------------------",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "00000000-0000-0000-0000-00000000000g",
    "1234-5678-9012-3456-7890-12345678901",
    "550e8400e29b41d4a716446655440000----",
  ];
  for (const u of badUuids) {
    if (validateUuid(u) !== null) {
      recordFinding(
        "medium",
        "validators",
        "MALFORMED_UUID_ACCEPTED",
        "validateUuid accepts non-UUID 36-char strings of hex/hyphens",
        u,
      );
    }
  }

  const badUrls = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "//evil.com/phish",
    "https://user:pass@evil.com",
    "http://example.com\nX-Injected: 1",
    "https://evil.com\\@good.com",
    "http:evil.com",
    "https://not a host",
    "localhost",
    "foo",
  ];
  for (const u of badUrls) {
    const out = safeHref(u);
    if (out !== null && (u.startsWith("javascript:") || u.startsWith("JaVa") || u.startsWith("data:") || u.startsWith("vbscript:") || u.startsWith("//") || u.includes("@") || u.includes("\n"))) {
      recordFinding("high", "safe-href", "UNSAFE_URL_ACCEPTED", "safeHref allowed unsafe URL", `${u} -> ${out}`);
    }
    if (out !== null && (u === "foo" || u === "localhost")) {
      recordFinding("low", "safe-href", "DOTLESS_HOST_UPGRADED", "safeHref upgraded dotless single word to https:// URL", `${u} -> ${out}`);
    }
  }

  // 30,000 mixed fuzz inputs
  const samples = [
    "https://example.com/path?a=1&b=2",
    "example.com/docs",
    "2026-12-19T12:00:00.123456Z",
    "2026-02-29T12:00:00Z", // invalid non-leap year!
    "2024-02-29T12:00:00Z", // valid leap year
    "2026-12-19T12:00:00+14:30", // invalid offset
    "100%_test\\star*",
    "hello\u0000\r\nworld",
    "Check https://a.com and https://b.com! (not javascript:alert(1))",
  ];
  let badLeapAccepted = 0;
  for (let user = 0; user < USERS; user++) {
    const s = samples[user % samples.length] + (user % 10 === 0 ? `_${user}` : "");
    safeHref(s);
    countSourceLinks(s);
    const tsOk = isFeedCursorTimestamp(s);
    if (s.startsWith("2026-02-29") && tsOk) badLeapAccepted += 1;
    if (s.startsWith("2026-12-19T12:00:00+14:30") && tsOk) {
      recordFinding("high", "feed-cursor", "INVALID_TZ_ACCEPTED", "Invalid timezone offset accepted", s);
    }
    isFeedCursor({ createdAt: s, id: `post-${user}` });
    validateSlug(s);
    validateUuid(s);
    const esc = escapePostgRESTLikePattern(s);
    if (user % samples.length === 6 && !esc.includes("\\%") && !esc.includes("\\_")) {
      recordFinding("high", "validators", "LIKE_ESCAPE_FAILED", "PostgREST LIKE wildcard not escaped", `${s} -> ${esc}`);
    }
    const clean = cleanPostgRESTEqualityValue(s);
    if (/[\u0000-\u001f\u007f]/.test(clean)) {
      recordFinding("high", "validators", "CONTROL_CHAR_NOT_STRIPPED", "Control char survived cleanPostgRESTEqualityValue");
    }
    // TSRG cursor round-trip on 10%
    if (user % 10 === 0) {
      const viewerId = "550e8400-e29b-41d4-a716-446655440000";
      const snapshotId = "660e8400-e29b-41d4-a716-446655440001";
      const token = encodeTsrgCursor(
        { v: 1, viewerId, snapshotId, position: user % 1000, expiresAt: 2_000_000_000 },
        secret,
      );
      const dec = decodeTsrgCursor(token, viewerId, secret, 1_900_000_000);
      if (!dec || dec.position !== user % 1000) {
        recordFinding("high", "tsrg-cursor", "ROUNDTRIP_FAIL", "TSRG cursor failed round-trip");
      }
      // Wrong viewer must fail
      if (decodeTsrgCursor(token, "770e8400-e29b-41d4-a716-446655440002", secret, 1_900_000_000) !== null) {
        recordFinding("critical", "tsrg-cursor", "CROSS_VIEWER_ACCEPTED", "TSRG cursor accepted for wrong viewer");
      }
    }
  }
  // Check trailing punctuation and malformed URL fragments don't inflate countSourceLinks
  const linkCount = countSourceLinks("See https://example.com, https://foo.bar). Not https://.");
  if (linkCount !== 2) {
    recordFinding("low", "source-links", "TRAILING_PUNCT_IN_URL", "countSourceLinks miscounted URLs with trailing punctuation or malformed fragments", `count=${linkCount}`);
  }

  // Test UUID v4 vs nil/non-v1-8 with tsrg-cursor and validateSlug length edge
  if (validateSlug("a".repeat(121)) !== null) {
    recordFinding("medium", "validators", "SLUG_MAX_LEN_BYPASS", "Slug > 120 chars accepted");
  }

  suiteMetrics.securityAndValidators = {
    checks: USERS,
    badLeapAccepted,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 8: Latency Metrics Registry (30,000 user URLs!) ──────────────────
{
  const started = performance.now();
  const reg = new MetricsRegistry();
  for (let user = 0; user < USERS; user++) {
    const uuid = `${user.toString(16).padStart(8, "0")}-e29b-41d4-a716-446655440000`;
    const label = routeLabel("GET", `/api/brains/${uuid}`);
    reg.recordRoute(label, 5 + (user % 50), true);
  }
  const snap = reg.snapshot();
  const routeKeys = Object.keys(snap.routes).length;
  if (routeKeys > 10) {
    recordFinding(
      "high",
      "latency-metrics",
      "UNBOUNDED_UUID_CARDINALITY",
      "routeLabel() does not normalize UUID/slug path segments, causing unbounded memory growth in MetricsRegistry under 30,000 users",
      `distinctRouteKeys=${routeKeys} sample="${Object.keys(snap.routes)[0]}"`,
    );
  }
  suiteMetrics.latencyMetrics = {
    requests: USERS,
    distinctRouteKeys: routeKeys,
    sampleLabels: Object.keys(snap.routes).slice(0, 3),
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Suite 9: Mission Stats & Room Logic (30,000 records) ───────────────────
{
  const started = performance.now();
  const missions = Array.from({ length: USERS }, (_, i) => ({
    category: i % 5000 === 0 ? "__proto__" : `cat-${i % 10}`,
    progress: (i * 13) % 101,
  }));
  const stats = computeCategoryStats(missions);
  const rate = computeCompletionRate(missions.map((m) => ({ completed: m.progress >= 50 })));
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    recordFinding("medium", "mission-stats", "BAD_COMPLETION_RATE", "Completion rate out of range", String(rate));
  }
  for (const s of stats) {
    if (!Number.isFinite(s.avg) || s.avg < 0 || s.avg > 100) {
      recordFinding("medium", "mission-stats", "BAD_CATEGORY_AVG", "Category avg out of range", JSON.stringify(s));
    }
  }
  // Check NaN progress poisoning category average
  const nanStats = computeCategoryStats([{ category: "health", progress: 80 }, { category: "health", progress: Number.NaN }]);
  if (Number.isNaN(nanStats[0]?.avg)) {
    recordFinding("low", "mission-stats", "NAN_PROGRESS_POISONS_AVG", "Single NaN mission progress makes entire category avg NaN", JSON.stringify(nanStats[0]));
  }
  // Check room logic with unknown/spoofed role or visibility
  for (let user = 0; user < 1000; user++) {
    const role = getRoomRole({ role: user === 0 ? "superadmin" : undefined, joinStatus: user % 2 === 0 ? "member" : "not_member" });
    if (user === 0 && role === ("superadmin" as unknown)) {
      recordFinding("low", "room-logic", "UNVALIDATED_ROOM_ROLE", "getRoomRole returns unvalidated stored role string as RoomRole", String(role));
    }
    const vis = getRoomVisibility({ visibility: user === 0 ? "unknown_vis" : undefined, privacy: "private" });
    if (user === 0 && vis === ("unknown_vis" as unknown)) {
      recordFinding("low", "room-logic", "UNVALIDATED_ROOM_VISIBILITY", "getRoomVisibility returns unvalidated stored visibility string", String(vis));
    }
  }
  // Random check with rng just to use it cleanly
  const sampleCheck = rng() >= 0;
  suiteMetrics.missionAndRoom = {
    records: USERS,
    completionRate: rate,
    categoryCount: stats.length,
    sampleCheck,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
  };
}

// ── Output summary ─────────────────────────────────────────────────────────
const mem = process.memoryUsage();
console.log(JSON.stringify({
  disclaimer: "Synthetic 30,000-user local simulation only — no real users, no live Supabase access, no production approval.",
  totalUsers: USERS,
  heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
  rssMb: Number((mem.rss / 1024 / 1024).toFixed(1)),
  findingCount: findings.length,
  findings,
  suiteMetrics,
}, null, 2));
