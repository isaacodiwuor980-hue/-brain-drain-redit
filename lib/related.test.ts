import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain, Post } from "./types";

const db = vi.hoisted(() => ({ getAllStrict: vi.fn(), getAll: vi.fn() }));
vi.mock("./db", () => ({ idb: db }));

import { getRelatedBrains, getRelatedPosts } from "./related";

const OWNER = "owner-a";
const OTHER = "owner-b";

function brain(id: string, tags: string[], localOwnerId: string | undefined): Brain {
  return {
    id,
    title: `Brain ${id}`,
    category: "General",
    description: "",
    created_at: 1,
    root_node_id: null,
    tags,
    localOwnerId,
  } as Brain;
}
function post(id: string, tags: string[], localOwnerId: string | undefined): Post {
  return {
    id,
    userId: "u",
    topicId: "general",
    content: "x",
    tags,
    reactions: {},
    commentCount: 0,
    createdAt: 1,
    localOwnerId,
  } as Post;
}

beforeEach(() => vi.clearAllMocks());

describe("owner-scoped related content", () => {
  it("never suggests another account's Brain that shares a tag", async () => {
    db.getAllStrict.mockResolvedValue([
      brain("mine", ["rust"], OWNER),
      brain("theirs", ["rust"], OTHER),
      brain("legacy", ["rust"], undefined),
    ]);
    const related = await getRelatedBrains(["rust"], "current", 5, OWNER);
    expect(related.map((b) => b.id)).toEqual(["mine"]);
  });

  it("never suggests another account's post that shares a tag", async () => {
    db.getAllStrict.mockResolvedValue([
      post("mine", ["rust"], OWNER),
      post("theirs", ["rust"], OTHER),
      post("legacy", ["rust"], undefined),
    ]);
    const related = await getRelatedPosts(["rust"], "current", 5, OWNER);
    expect(related.map((p) => p.id)).toEqual(["mine"]);
  });

  it("returns nothing when there is no active account", async () => {
    db.getAllStrict.mockResolvedValue([brain("mine", ["rust"], OWNER)]);
    expect(await getRelatedBrains(["rust"], "current", 5, null)).toEqual([]);
    expect(await getRelatedBrains(["rust"], "current", 5)).toEqual([]);
    expect(db.getAllStrict).not.toHaveBeenCalled();
  });

  it("reads through the strict reader so a failure is not shown as empty success", async () => {
    db.getAllStrict.mockRejectedValue(new Error("blocked"));
    await expect(getRelatedBrains(["rust"], "current", 5, OWNER)).rejects.toThrow("blocked");
  });
});
