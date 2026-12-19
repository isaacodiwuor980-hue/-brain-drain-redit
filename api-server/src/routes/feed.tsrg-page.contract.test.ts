import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  get: vi.fn(),
  lookupMappedIdentity: vi.fn(),
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    get: state.get,
    isConfigured: () => true,
    getOne: vi.fn(),
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

vi.mock("../middleware/auth", () => ({
  optionalAuth(_req: unknown, _res: unknown, next: () => void) { next(); },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: state.lookupMappedIdentity,
}));

import { fetchTsrgFeedPage } from "./feed";

const posts = [
  { id: "post-supported", user_id: "author-1", topic_id: "topic-a", content: "supported", tags: [], post_type: "post", event: null, media_urls: [], brain_id: null, repost_count: 0, created_at: "2026-12-16T10:00:00.000Z", comment_count: 0, topic: null, author: null },
  { id: "post-unknown", user_id: "author-2", topic_id: "topic-a", content: "unknown", tags: [], post_type: "post", event: null, media_urls: [], brain_id: null, repost_count: 0, created_at: "2026-12-16T10:00:00.000Z", comment_count: 0, topic: null, author: null },
  { id: "post-opposed", user_id: "author-3", topic_id: "topic-a", content: "opposed", tags: [], post_type: "post", event: null, media_urls: [], brain_id: null, repost_count: 0, created_at: "2026-12-16T10:00:00.000Z", comment_count: 0, topic: null, author: null },
];

const signals = posts.map(post => ({
  post_id: post.id,
  brigade_damping: 1,
  brigade_until: null,
  ring_damping: 1,
  ring_until: null,
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const votes = [
  ...Array.from({ length: 5 }, (_, i) => ({ target_id: "post-supported", user_id: uuid(i + 1), reaction_type: "upvote", tier: "life" })),
  ...Array.from({ length: 5 }, (_, i) => ({ target_id: "post-opposed", user_id: uuid(i + 101), reaction_type: "downvote", tier: "life" })),
];

function installDatabase(overrides: {
  postRows?: typeof posts;
  reactionRows?: typeof votes;
  coordinationRows?: typeof signals;
  topicRows?: Array<{ topic_id: string }>;
} = {}) {
  const postRows = overrides.postRows ?? posts;
  const reactionRows = overrides.reactionRows ?? votes;
  const coordinationRows = overrides.coordinationRows ?? signals;
  const topicRows = overrides.topicRows ?? [];
  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "posts") return postRows;
    if (table === "post_flag_state") return coordinationRows;
    if (table === "topic_followers") return topicRows;
    if (table === "reactions") {
      return options.filters?.reaction_tier_source === "eq.explicit_choice" ? reactionRows : [];
    }
    throw new Error(`Unexpected table read: ${table}`);
  });
}

describe("TSRG server feed-page adapter (synthetic database contract)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.lookupMappedIdentity.mockResolvedValue(null);
    installDatabase();
  });

  it("ranks a complete page from server-owned post votes and keeps internal signals private", async () => {
    const page = await fetchTsrgFeedPage({} as Request, undefined, 20, 0, null);

    expect(page.posts.map(post => post.id)).toEqual([
      "post-supported",
      "post-unknown",
      "post-opposed",
    ]);
    expect(page.hasMore).toBe(false);
    for (const post of page.posts) {
      expect(post).not.toHaveProperty("rankingScore");
      expect(post).not.toHaveProperty("supportSignal");
      expect(post).not.toHaveProperty("explicitVoteCount");
      expect(post).not.toHaveProperty("voterId");
    }
    expect(state.get).toHaveBeenCalledWith("reactions", expect.objectContaining({
      filters: expect.objectContaining({
        target_type: "eq.post",
        reaction_tier_source: "eq.explicit_choice",
      }),
      limit: 999,
    }));
  });

  it("fails closed when any candidate lacks a coordination-signal row", async () => {
    installDatabase({ coordinationRows: signals.slice(0, 2) });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Incomplete TSRG coordination signals");
  });

  it("fails closed when the bounded vote aggregate reaches its cap", async () => {
    const capped = Array.from({ length: 999 }, (_, i) => ({
      target_id: "post-supported",
      user_id: uuid(i + 1),
      reaction_type: "upvote",
      tier: "life",
    }));
    installDatabase({ reactionRows: capped });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("TSRG vote aggregate cap reached");
  });

  it("rejects malformed server vote identities before ranking", async () => {
    installDatabase({
      reactionRows: [{ target_id: "post-supported", user_id: "not-a-uuid", reaction_type: "upvote", tier: "life" }],
    });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Invalid TSRG vote aggregate row");
  });

  it("uses only a mapped identity's explicit followed topics for relevance", async () => {
    const topicPosts = [
      { ...posts[0], topic_id: "topic-followed" },
      { ...posts[1], topic_id: "topic-other" },
    ];
    const topicSignals = topicPosts.map(post => ({
      post_id: post.id, brigade_damping: 1, brigade_until: null, ring_damping: 1, ring_until: null,
    }));
    installDatabase({
      postRows: topicPosts,
      reactionRows: [],
      coordinationRows: topicSignals,
      topicRows: [{ topic_id: "topic-followed" }],
    });
    state.lookupMappedIdentity.mockResolvedValue("00000000-0000-4000-8000-000000000999");

    const req = { auth: { uid: "00000000-0000-4000-8000-000000000998" } } as unknown as Request;
    const page = await fetchTsrgFeedPage(req, undefined, 20, 0, null);

    expect(page.posts[0].id).toBe("post-supported");
    expect(state.lookupMappedIdentity).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000998");
    expect(state.get).toHaveBeenCalledWith("topic_followers", expect.objectContaining({
      filters: { user_id: "eq.00000000-0000-4000-8000-000000000999" },
      limit: 501,
    }));
  });

  it("normalizes null, negative, or non-integer legacy counters instead of crashing the ranker", async () => {
    installDatabase({
      postRows: [
        { ...posts[0], comment_count: null, repost_count: -3 },
        { ...posts[1], comment_count: 1.5, repost_count: Number.NaN },
      ],
      reactionRows: [],
      coordinationRows: signals.slice(0, 2),
      topicRows: [],
    });

    const page = await fetchTsrgFeedPage({} as Request, undefined, 20, 0, null);
    expect(page.posts).toHaveLength(2);
    expect(page.posts.map(p => p.id).sort()).toEqual([posts[0].id, posts[1].id].sort());
  });
});
