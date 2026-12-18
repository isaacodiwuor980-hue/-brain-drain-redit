import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "@/lib/types";

const fakeDb = vi.hoisted(() => {
  const stores = new Map<string, Map<string, unknown>>();
  const store = (name: string) => {
    let existing = stores.get(name);
    if (!existing) {
      existing = new Map();
      stores.set(name, existing);
    }
    return existing;
  };
  return { stores, store };
});

vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: vi.fn(async (name: string) => Array.from(fakeDb.store(name).values())),
    putStrict: vi.fn(async (name: string, value: { id: string }) => {
      fakeDb.store(name).set(value.id, value);
    }),
    putAllStrict: vi.fn(async (name: string, values: { id: string }[]) => {
      for (const value of values) fakeDb.store(name).set(value.id, value);
    }),
    deleteStrict: vi.fn(async (name: string, key: string) => {
      fakeDb.store(name).delete(key);
    }),
  },
}));

import {
  loadSavedPosts,
  removeSavedPost,
  resetSavedPostsStoreForTests,
  toggleSavedPost,
} from "./use-saved-posts";

const OWNER = "owner-a";
const OTHER = "owner-b";

function post(id: string, content = `content ${id}`): Post {
  return {
    id,
    userId: "user-1",
    topicId: "topic-1",
    title: `title ${id}`,
    content,
    postType: "post",
    reactions: {},
    commentCount: 0,
    createdAt: 1_700_000_000_000,
    authorName: "Isaac Aura",
  } as Post;
}

beforeEach(() => {
  fakeDb.stores.clear();
  resetSavedPostsStoreForTests();
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage,
  });
});

describe("saved posts store", () => {
  it("loads an empty list for a fresh account", async () => {
    await loadSavedPosts(OWNER);
    const rows = await fakeDb.store("saved_posts").values();
    expect(Array.from(rows)).toHaveLength(0);
  });

  it("saves and unsaves, and the second toggle removes the row", async () => {
    await loadSavedPosts(OWNER);
    expect(await toggleSavedPost(OWNER, post("p1"))).toBe(true);
    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(true);

    expect(await toggleSavedPost(OWNER, post("p1"))).toBe(false);
    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(false);
  });

  it("keeps accounts isolated", async () => {
    await loadSavedPosts(OWNER);
    await toggleSavedPost(OWNER, post("p1"));
    await loadSavedPosts(OTHER);
    expect(fakeDb.store("saved_posts").has(`${OTHER}:p1`)).toBe(false);
    // The other account's toggle must not delete the first account's row.
    await toggleSavedPost(OTHER, post("p1"));
    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(true);
    expect(fakeDb.store("saved_posts").has(`${OTHER}:p1`)).toBe(true);
  });

  it("removes by post id", async () => {
    await loadSavedPosts(OWNER);
    await toggleSavedPost(OWNER, post("p1"));
    await removeSavedPost(OWNER, "p1");
    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(false);
  });

  it("migrates legacy bookmarks once, including uncached ids", async () => {
    fakeDb.store("posts").set("p1", post("p1"));
    await loadSavedPosts(OWNER, ["p1", "p2"]);

    const rows = Array.from(fakeDb.store("saved_posts").values()) as {
      postId: string;
      snapshot: { content: string };
    }[];
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.postId === "p1")?.snapshot.content).toBe("content p1");
    // An id with no cached post is kept as an explicit "unavailable" row.
    expect(rows.find((row) => row.postId === "p2")?.snapshot.content).toBe("");
    expect(globalThis.localStorage.getItem(`mindspool-saved-migrated:${OWNER}`)).toBe("1");
  });

  it("does not resurrect a save the user removed after migration", async () => {
    fakeDb.store("posts").set("p1", post("p1"));
    await loadSavedPosts(OWNER, ["p1"]);
    await removeSavedPost(OWNER, "p1");
    expect(fakeDb.store("saved_posts").size).toBe(0);

    await loadSavedPosts(OWNER, ["p1"], { force: true });
    expect(fakeDb.store("saved_posts").size).toBe(0);
  });

  it("does not duplicate rows when the same load runs twice", async () => {
    await loadSavedPosts(OWNER);
    await toggleSavedPost(OWNER, post("p1"));
    await loadSavedPosts(OWNER, [], { force: true });
    expect(fakeDb.store("saved_posts").size).toBe(1);
  });

  it("a toggle made while the first load is in flight is not erased by that load", async () => {
    // Regression: loadSavedPosts starts from the mount effect. If the user taps
    // the bookmark before its IndexedDB read resolves, the older read's emit
    // overwrote the optimistic save and the post vanished from Saved until the
    // next remount. Observable through the store: after the race, toggling the
    // same post must UNSAVE it (return false), not save it again (true).
    const dbModule = await import("@/lib/db");
    let releaseRead!: (rows: unknown[]) => void;
    vi.mocked(dbModule.idb.getAllStrict).mockImplementationOnce(
      () => new Promise<unknown[]>((resolve) => { releaseRead = resolve; }) as never,
    );

    const inFlightLoad = loadSavedPosts(OWNER);
    await vi.waitFor(() => expect(dbModule.idb.getAllStrict).toHaveBeenCalled());

    expect(await toggleSavedPost(OWNER, post("p1"))).toBe(true);

    // The stale read resolves with the pre-save (empty) store.
    releaseRead([]);
    await inFlightLoad;

    // The in-memory list must still contain the save the user just made.
    expect(await toggleSavedPost(OWNER, post("p1"))).toBe(false);
    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(false);
  });

  it("a remove made while a reload is in flight is not resurrected by that reload", async () => {
    await loadSavedPosts(OWNER);
    await toggleSavedPost(OWNER, post("p1"));
    const dbModule = await import("@/lib/db");
    let releaseRead!: (rows: unknown[]) => void;
    vi.mocked(dbModule.idb.getAllStrict).mockImplementationOnce(
      () => new Promise<unknown[]>((resolve) => { releaseRead = resolve; }) as never,
    );

    const inFlightReload = loadSavedPosts(OWNER, [], { force: true });
    await vi.waitFor(() => expect(dbModule.idb.getAllStrict).toHaveBeenCalled());
    await removeSavedPost(OWNER, "p1");
    // The stale reload still sees the row that existed before the removal.
    releaseRead([
      {
        id: `${OWNER}:p1`,
        ownerId: OWNER,
        postId: "p1",
        savedAt: 1,
        snapshot: { content: "content p1", createdAt: 1 },
      },
    ]);
    await inFlightReload;

    expect(fakeDb.store("saved_posts").has(`${OWNER}:p1`)).toBe(false);
    // Removing again is a no-op, and saving is a fresh save — proving the
    // stale row never re-entered the in-memory list.
    expect(await toggleSavedPost(OWNER, post("p1"))).toBe(true);
  });
});
