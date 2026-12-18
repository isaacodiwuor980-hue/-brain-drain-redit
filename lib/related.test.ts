import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { getRelatedBrains, getRelatedPosts } from "./related";
import type { Brain, Post } from "./types";

const aliceBrain = (
  id: string,
  tags: string[],
  owner: string | undefined = "alice",
  extra: Record<string, unknown> = {},
) => ({
  id,
  title: id,
  category: "",
  description: "",
  created_at: 1,
  root_node_id: null,
  tags,
  ...(owner ? { localOwnerId: owner } : {}),
  ...extra,
}) as Brain & { __cloudMetadataOnly?: boolean };

const post = (id: string, tags: string[], owner?: string) => ({
  id,
  content: id,
  topicId: "general",
  userId: owner ?? "legacy-user",
  createdAt: 1,
  reactions: {},
  commentCount: 0,
  tags,
  ...(owner ? { localOwnerId: owner } : {}),
}) as Post;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

describe("account-scoped related local content", () => {
  it("returns tag-matched Brains owned by the active account only", async () => {
    await idb.putStrict("brains", aliceBrain("alice-current", ["reasoning"]));
    await idb.putStrict("brains", aliceBrain("alice-related", ["AI", "reasoning"]));
    await idb.putStrict("brains", aliceBrain("bob-related", ["ai", "reasoning"], "bob"));
    await idb.putStrict("brains", aliceBrain("legacy-related", ["ai", "reasoning"], undefined));
    await idb.putStrict("brains", aliceBrain("cloud-stub", ["ai", "reasoning"], "alice", { __cloudMetadataOnly: true }));

    const result = await getRelatedBrains(["ai"], "alice", "alice-current");
    expect(result.map((item) => item.id)).toEqual(["alice-related"]);
  });

  it("returns no Brains when an account owner is unavailable", async () => {
    await idb.putStrict("brains", aliceBrain("alice-related", ["ai"]));
    await expect(getRelatedBrains(["ai"], null)).resolves.toEqual([]);
  });

  it("returns tag-matched posts owned by the active account only", async () => {
    await idb.putStrict("posts", post("alice-current-post", ["reasoning"], "alice"));
    await idb.putStrict("posts", post("alice-related-post", ["ai", "reasoning"], "alice"));
    await idb.putStrict("posts", post("bob-related-post", ["ai", "reasoning"], "bob"));
    await idb.putStrict("posts", post("legacy-related-post", ["ai", "reasoning"]));

    const result = await getRelatedPosts(["ai"], "alice", "alice-current-post");
    expect(result.map((item) => item.id)).toEqual(["alice-related-post"]);
  });

  it("returns no posts when an account owner is unavailable", async () => {
    await idb.putStrict("posts", post("alice-related-post", ["ai", "reasoning"], "alice"));
    await expect(getRelatedPosts(["ai"], undefined)).resolves.toEqual([]);
  });
});
