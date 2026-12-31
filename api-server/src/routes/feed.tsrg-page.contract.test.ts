import { describe, expect, it, beforeEach, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  get: vi.fn(),
  getOne: vi.fn(),
  rpc: vi.fn(),
  lookupMappedIdentity: vi.fn(),
  feedInterestTrackingGate: false,
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    get: state.get,
    getOne: state.getOne,
    rpc: state.rpc,
    isConfigured: () => true,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get feedInterestTracking() { return state.feedInterestTrackingGate; },
  },
}));

vi.mock("../middleware/auth", () => ({
  optionalAuth(_req: unknown, _res: unknown, next: () => void) { next(); },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: state.lookupMappedIdentity,
}));

import { fetchTsrgFeedPage } from "./feed";

const candidatePosts = [
  {
    id: "post-supported",
    user_id: "00000000-0000-4000-8000-000000000011",
    topic_id: "topic-a",
    content: "supported",
    tags: [],
    post_type: "post",
    event: null,
    media_urls: [],
    brain_id: null,
    repost_count: 0,
    created_at: "2026-12-16T10:00:00.000Z",
    comment_count: 0,
    topic_name: null,
    author_display_name: null,
    author_avatar_url: null,
  },
  {
    id: "post-unknown",
    user_id: "00000000-0000-4000-8000-000000000012",
    topic_id: "topic-a",
    content: "unknown",
    tags: [],
    post_type: "post",
    event: null,
    media_urls: [],
    brain_id: null,
    repost_count: 0,
    created_at: "2026-12-16T10:00:00.000Z",
    comment_count: 0,
    topic_name: null,
    author_display_name: null,
    author_avatar_url: null,
  },
  {
    id: "post-opposed",
    user_id: "00000000-0000-4000-8000-000000000013",
    topic_id: "topic-a",
    content: "opposed",
    tags: [],
    post_type: "post",
    event: null,
    media_urls: [],
    brain_id: null,
    repost_count: 0,
    created_at: "2026-12-16T10:00:00.000Z",
    comment_count: 0,
    topic_name: null,
    author_display_name: null,
    author_avatar_url: null,
  },
];

const signals = candidatePosts.map((post) => ({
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
  candidateRows?: typeof candidatePosts;
  reactionRows?: typeof votes;
  coordinationRows?: typeof signals;
  topicRows?: Array<{ topic_id: string }>;
  personalizationPref?: { enabled: boolean } | null;
} = {}) {
  const candidateRows = overrides.candidateRows ?? candidatePosts;
  const reactionRows = overrides.reactionRows ?? votes;
  const coordinationRows = overrides.coordinationRows ?? signals;
  const topicRows = overrides.topicRows ?? [];
  const personalizationPref = overrides.personalizationPref ?? { enabled: false };

  const profileRows = reactionRows.map((row) => ({ id: row.user_id, created_at: "2026-01-01T00:00:00.000Z" }));

  state.rpc.mockImplementation(async (name: string) => {
    if (name === "get_tsrg_feed_candidates_v1") return candidateRows;
    throw new Error(`Unexpected RPC call: ${name}`);
  });

  state.getOne.mockImplementation(async (table: string) => {
    if (table === "feed_personalization_preferences") return personalizationPref;
    throw new Error(`Unexpected getOne read: ${table}`);
  });

  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "post_flag_state") return coordinationRows;
    if (table === "profiles") return profileRows;
    if (table === "experts") return [];
    if (table === "topic_followers") return topicRows;
    if (table === "reactions") {
      return options.filters?.reaction_tier_source === "eq.explicit_choice" ? reactionRows : [];
    }
    throw new Error(`Unexpected table read: ${table}`);
  });
}

describe("TSRG server feed-page adapter (central pre-ranking auth + personalization contract)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.feedInterestTrackingGate = false;
    state.lookupMappedIdentity.mockResolvedValue(null);
    installDatabase();
  });

  it("retrieves pre-authorized candidates via get_tsrg_feed_candidates_v1 before ranking and never reads raw posts", async () => {
    const page = await fetchTsrgFeedPage({} as Request, undefined, 20, 0, null);

    expect(state.rpc).toHaveBeenCalledWith("get_tsrg_feed_candidates_v1", {
      p_viewer_id: null,
      p_topic_id: null,
      p_after_created_at: null,
      p_after_id: null,
      p_limit: 101,
    });
    expect(state.get.mock.calls.some(([table]) => table === "posts")).toBe(false);
    expect(page.posts.map((post) => post.id)).toEqual([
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
      limit: 1000,
      offset: 0,
    }));
  });

  it("rejects offset > 0 pagination so unindexed offsets cannot bypass cursor candidate authorization", async () => {
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 20, null))
      .rejects.toThrow("TSRG live ranking requires cursor pagination");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed or duplicate candidate rows from get_tsrg_feed_candidates_v1", async () => {
    installDatabase({ candidateRows: [candidatePosts[0], candidatePosts[0]] });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Invalid TSRG candidate row");
  });

  it("fails closed when any candidate lacks a coordination-signal row", async () => {
    installDatabase({ coordinationRows: signals.slice(0, 2) });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Incomplete TSRG coordination signals");
  });

  it("still ranks a popular page, and fails closed only past the row cap", async () => {
    const many = Array.from({ length: 999 }, (_, i) => ({
      target_id: "post-supported",
      user_id: uuid(i + 1),
      reaction_type: "upvote",
      tier: "life",
    }));
    installDatabase({ reactionRows: many });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null)).resolves.toBeDefined();

    // Every page comes back full, so the total can never be shown to be complete.
    installDatabase({
      reactionRows: Array.from({ length: 1000 }, (_, i) => ({
        target_id: "post-supported", user_id: uuid(i + 1), reaction_type: "upvote", tier: "life",
      })),
    });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Row cap reached for reactions");
  });

  it("rejects malformed server vote identities before ranking", async () => {
    installDatabase({
      reactionRows: [{ target_id: "post-supported", user_id: "not-a-uuid", reaction_type: "upvote", tier: "life" }],
    });
    await expect(fetchTsrgFeedPage({} as Request, undefined, 20, 0, null))
      .rejects.toThrow("Invalid TSRG vote aggregate row");
  });

  it("uses mapped viewer identity for candidate authorization and respects personalization opt-in", async () => {
    const topicPosts = [
      { ...candidatePosts[0], topic_id: "topic-followed" },
      { ...candidatePosts[1], topic_id: "topic-other" },
    ];
    const topicSignals = topicPosts.map((post) => ({
      post_id: post.id,
      brigade_damping: 1,
      brigade_until: null,
      ring_damping: 1,
      ring_until: null,
    }));
    installDatabase({
      candidateRows: topicPosts,
      reactionRows: [],
      coordinationRows: topicSignals,
      topicRows: [{ topic_id: "topic-followed" }],
      personalizationPref: { enabled: true },
    });
    state.lookupMappedIdentity.mockResolvedValue("00000000-0000-4000-8000-000000000999");

    const req = { auth: { uid: "00000000-0000-4000-8000-000000000998" } } as unknown as Request;
    const page = await fetchTsrgFeedPage(req, undefined, 20, 0, null);

    expect(state.rpc).toHaveBeenCalledWith("get_tsrg_feed_candidates_v1", expect.objectContaining({
      p_viewer_id: "00000000-0000-4000-8000-000000000999",
    }));
    expect(page.posts[0].id).toBe("post-supported");
    expect(state.lookupMappedIdentity).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000998");
    expect(state.getOne).toHaveBeenCalledWith("feed_personalization_preferences", expect.objectContaining({
      filters: { user_id: "eq.00000000-0000-4000-8000-000000000999" },
    }));
    expect(state.get).toHaveBeenCalledWith("topic_followers", expect.objectContaining({
      filters: { user_id: "eq.00000000-0000-4000-8000-000000000999" },
      limit: 501,
    }));
  });

  it("never reads topic_followers when the viewer has personalization disabled", async () => {
    installDatabase({
      candidateRows: candidatePosts,
      reactionRows: [],
      coordinationRows: signals,
      topicRows: [{ topic_id: "topic-a" }],
      personalizationPref: { enabled: false },
    });
    state.lookupMappedIdentity.mockResolvedValue("00000000-0000-4000-8000-000000000999");

    const req = { auth: { uid: "00000000-0000-4000-8000-000000000999" } } as unknown as Request;
    await fetchTsrgFeedPage(req, undefined, 20, 0, null);

    expect(state.getOne).toHaveBeenCalledWith("feed_personalization_preferences", expect.anything());
    expect(state.get.mock.calls.some(([table]) => table === "topic_followers")).toBe(false);
  });

  it("fails closed when reading personalization preference errors unexpectedly", async () => {
    state.lookupMappedIdentity.mockResolvedValue("00000000-0000-4000-8000-000000000999");
    state.getOne.mockRejectedValueOnce(new Error("preference store unavailable"));

    const req = { auth: { uid: "00000000-0000-4000-8000-000000000999" } } as unknown as Request;
    await expect(fetchTsrgFeedPage(req, undefined, 20, 0, null))
      .rejects.toThrow("preference store unavailable");
  });
});
