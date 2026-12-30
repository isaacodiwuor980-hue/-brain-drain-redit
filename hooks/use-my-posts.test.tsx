/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "@/lib/types";

const fakeDb = vi.hoisted(() => {
  const stores = new Map<string, Map<string, unknown>>();
  const store = (name: string) => {
    let existing = stores.get(name);
    if (!existing) { existing = new Map(); stores.set(name, existing); }
    return existing;
  };
  return { stores, store };
});
vi.mock("@/lib/db", () => ({
  idb: {
    getAllStrict: vi.fn(async (name: string) => Array.from(fakeDb.store(name).values())),
    deleteStrict: vi.fn(async (name: string, key: string) => { fakeDb.store(name).delete(key); }),
  },
}));

import {
  deleteMyLocalPost,
  loadMyPosts,
  LOCAL_POSTS_CHANGED_EVENT,
  resetMyPostsStoreForTests,
  useMyPosts,
  type UseMyPostsResult,
} from "./use-my-posts";

const OWNER = "owner-a";
const OTHER = "owner-b";
function post(id: string, localOwnerId: string | undefined, createdAt = 1_700_000_000_000): Post {
  return {
    id,
    userId: "user-1",
    topicId: "general",
    content: "content " + id,
    reactions: {},
    commentCount: 0,
    createdAt,
    localOwnerId,
  } as Post;
}
let latest: UseMyPostsResult | null = null;
function Probe({ ownerId }: { ownerId: string }) {
  const value = useMyPosts(ownerId);
  useEffect(() => { latest = value; }, [value]);
  return <div>{value.posts.map((p) => p.id).join(",")}</div>;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fakeDb.stores.clear();
  resetMyPostsStoreForTests();
  latest = null;
});
async function mount(ownerId = OWNER) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<Probe ownerId={ownerId} />));
  await vi.waitFor(() => expect(latest && !latest.isLoading).toBe(true));
  return { element, root };
}
describe("on-device posts store", () => {
  it("lists only the active account's posts, newest first", async () => {
    fakeDb.store("posts").set("old", post("old", OWNER));
    fakeDb.store("posts").set("new", post("new", OWNER, 1_800_000_000_000));
    fakeDb.store("posts").set("theirs", post("theirs", OTHER));
    fakeDb.store("posts").set("legacy", post("legacy", undefined));
    const { element, root } = await mount();
    try {
      expect(latest?.posts.map((p) => p.id)).toEqual(["new", "old"]);
      expect(element.textContent).toBe("new,old");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("deletes an owned post and refuses another account's post", async () => {
    fakeDb.store("posts").set("mine", post("mine", OWNER));
    fakeDb.store("posts").set("theirs", post("theirs", OTHER));
    const { element, root } = await mount();
    try {
      await act(async () => { await latest?.remove("mine"); });
      expect(fakeDb.store("posts").has("mine")).toBe(false);
      expect(latest?.posts.map((p) => p.id)).toEqual([]);
      await expect(deleteMyLocalPost(OWNER, "theirs")).rejects.toThrow(/owned by the active account/i);
      expect(fakeDb.store("posts").has("theirs")).toBe(true);
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not delete a missing post silently", async () => {
    await loadMyPosts(OWNER, { force: true });
    await expect(deleteMyLocalPost(OWNER, "ghost")).rejects.toThrow(/owned by the active account/i);
  });

  it("shows no other owner's rows", async () => {
    fakeDb.store("posts").set("theirs", post("theirs", OTHER));
    const { element, root } = await mount(OWNER);
    try { expect(latest?.posts).toEqual([]); }
    finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("reloads newly added posts on remount and on LOCAL_POSTS_CHANGED_EVENT", async () => {
    fakeDb.store("posts").set("first", post("first", OWNER, 1_700_000_000_000));
    const firstMount = await mount(OWNER);
    expect(latest?.posts.map((p) => p.id)).toEqual(["first"]);
    await act(async () => firstMount.root.unmount());
    firstMount.element.remove();

    fakeDb.store("posts").set("second", post("second", OWNER, 1_800_000_000_000));
    const secondMount = await mount(OWNER);
    try {
      expect(latest?.posts.map((p) => p.id)).toEqual(["second", "first"]);

      fakeDb.store("posts").set("third", post("third", OWNER, 1_900_000_000_000));
      await act(async () => {
        window.dispatchEvent(new CustomEvent(LOCAL_POSTS_CHANGED_EVENT, {
          detail: { ownerId: OWNER, action: "created", source: "use-social" },
        }));
      });
      await vi.waitFor(() => expect(latest?.posts.map((p) => p.id)).toEqual(["third", "second", "first"]));
    } finally {
      await act(async () => secondMount.root.unmount());
      secondMount.element.remove();
    }
  });
});
