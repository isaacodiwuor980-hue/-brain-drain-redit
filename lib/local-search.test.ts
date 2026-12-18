import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Post } from "./types";

const db = vi.hoisted(() => ({ getAllStrict: vi.fn() }));
vi.mock("./db", () => ({ idb: db }));

import { loadLocalSearchRecords, isOwnedLocalBrain, isOwnedLocalPost } from "./local-search";

const OWNER = "owner-a";
const OTHER = "owner-b";

function brain(overrides: Partial<Brain> & { __cloudMetadataOnly?: boolean } = {}): Brain & { __cloudMetadataOnly?: boolean } {
  return {
    id: "brain-1",
    title: "Decision Brain",
    category: "General",
    description: "desc",
    created_at: 1000,
    root_node_id: null,
    localOwnerId: OWNER,
    ...overrides,
  } as Brain & { __cloudMetadataOnly?: boolean };
}
function post(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    userId: OWNER,
    topicId: "general",
    content: "hello",
    reactions: {},
    commentCount: 0,
    createdAt: 1000,
    localOwnerId: OWNER,
    ...overrides,
  } as Post;
}

beforeEach(() => vi.clearAllMocks());

describe("owner-scoped local search reader (F1)", () => {
  it("returns only records explicitly owned by the active account", async () => {
    db.getAllStrict.mockImplementation(async (store: string) =>
      store === "brains"
        ? [brain({ id: "mine", localOwnerId: OWNER }), brain({ id: "theirs", localOwnerId: OTHER }), brain({ id: "legacy", localOwnerId: undefined })]
        : [post({ id: "p-mine", localOwnerId: OWNER }), post({ id: "p-theirs", localOwnerId: OTHER }), post({ id: "p-legacy", localOwnerId: undefined })],
    );
    const records = await loadLocalSearchRecords(OWNER);
    expect(records.brains.map((b) => b.id)).toEqual(["mine"]);
    expect(records.posts.map((p) => p.id)).toEqual(["p-mine"]);
  });

  it("never returns another account's records or unowned legacy rows", async () => {
    db.getAllStrict.mockResolvedValue([
      brain({ id: "theirs", localOwnerId: OTHER }),
      brain({ id: "legacy", localOwnerId: undefined }),
    ]);
    const records = await loadLocalSearchRecords(OWNER);
    expect(records.brains).toEqual([]);
  });

  it("drops cloud metadata stubs and refuses records owned by someone else", () => {
    expect(isOwnedLocalBrain(brain({ __cloudMetadataOnly: true }), OWNER)).toBe(false);
    expect(isOwnedLocalBrain(brain({ localOwnerId: OTHER }), OWNER)).toBe(false);
    expect(isOwnedLocalBrain(brain({ localOwnerId: undefined }), OWNER)).toBe(false);
    expect(isOwnedLocalBrain(brain(), OWNER)).toBe(true);
    expect(isOwnedLocalPost(post(), OWNER)).toBe(true);
    expect(isOwnedLocalPost(post({ localOwnerId: OTHER }), OWNER)).toBe(false);
    expect(isOwnedLocalPost(post({ localOwnerId: undefined }), OWNER)).toBe(false);
  });

  it("applies the same preview-sample rule as the Library list", async () => {
    const { isVisibleLocalBrain } = await import("./local-brain-visibility");
    // Whether a sample is hidden depends on the build mode (DEV keeps them),
    // so assert the invariant the search reader relies on: the reader and the
    // Library call the same shared predicate.
    const sample = brain({ isDevelopmentSample: true });
    expect(isOwnedLocalBrain(sample, OWNER)).toBe(isVisibleLocalBrain(sample));
  });

  it("sorts newest first and returns empty for a missing owner without reading storage", async () => {
    db.getAllStrict.mockImplementation(async (store: string) =>
      store === "brains"
        ? [brain({ id: "older", created_at: 10 }), brain({ id: "newer", created_at: 20 })]
        : [post({ id: "p-older", createdAt: 10 }), post({ id: "p-newer", createdAt: 20 })],
    );
    const records = await loadLocalSearchRecords(OWNER);
    expect(records.brains.map((b) => b.id)).toEqual(["newer", "older"]);
    expect(records.posts.map((p) => p.id)).toEqual(["p-newer", "p-older"]);

    db.getAllStrict.mockClear();
    expect(await loadLocalSearchRecords(null)).toEqual({ brains: [], posts: [] });
    expect(db.getAllStrict).not.toHaveBeenCalled();
  });

  it("propagates a storage failure instead of returning a false empty result", async () => {
    db.getAllStrict.mockRejectedValue(new Error("blocked"));
    await expect(loadLocalSearchRecords(OWNER)).rejects.toThrow("blocked");
  });
});
