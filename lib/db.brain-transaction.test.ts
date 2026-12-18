import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, openDB, resetDBConnection } from "./db";

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

const owner = "local-user-a";
const ownedBrain = (id: string, localOwnerId = owner) => ({ id, localOwnerId, title: id });
const ownedNode = (id: string, brain_id: string, localOwnerId = owner) => ({ id, brain_id, localOwnerId });
describe("owner-checked local brain transactions", () => {
  it("commits the brain and all nodes in one transaction", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("n1", "b1"), ownedNode("n2", "b1")], owner);
    expect(await idb.get("brains", "b1")).toEqual(ownedBrain("b1"));
    expect(await idb.get("nodes", "n1")).toEqual(ownedNode("n1", "b1", owner));
    expect(await idb.get("nodes", "n2")).toEqual(ownedNode("n2", "b1"));
  });

  it("rolls back the brain and earlier nodes if a node cannot be stored", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const invalid = { id: "bad", brain_id: "b1", cannotClone: () => {} };
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("n1", "b1"), invalid], owner)).rejects.toThrow();
    expect(await idb.get("brains", "b1")).toBeUndefined();
    expect(await idb.get("nodes", "n1")).toBeUndefined();
  });

  it("rejects a node ID already owned by another brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("shared", "b1")], owner);
    await expect(idb.saveBrainWithNodes(ownedBrain("b2"), [ownedNode("shared", "b2")], owner)).rejects.toThrow(/node.*conflict/i);
    expect(await idb.get("brains", "b2")).toBeUndefined();
    expect(await idb.get("nodes", "shared")).toEqual(ownedNode("shared", "b1", owner));
  });

  it("rejects mismatched and duplicate node identifiers without changing records", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("x", "b2")], owner)).rejects.toThrow();
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("x", "b1"), ownedNode("x", "b1")], owner)).rejects.toThrow();
    expect(await idb.get("brains", "b1")).toBeUndefined();
  });

  it("rejects unauthenticated, mismatched and forged owners", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [], "")).rejects.toThrow(/ownership/i);
    await expect(idb.saveBrainWithNodes(ownedBrain("b1", "local-user-b"), [], owner)).rejects.toThrow(/ownership/i);
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [], "local-user-b")).rejects.toThrow(/ownership/i);
    expect(await idb.get("brains", "b1")).toBeUndefined();
  });

  it("does not claim a legacy unowned record during a save", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", { id: "legacy", title: "Unowned old record" });
    await expect(idb.saveBrainWithNodes(ownedBrain("legacy"), [], owner)).rejects.toThrow(/unverified account/i);
    expect(await idb.get("brains", "legacy")).toEqual({ id: "legacy", title: "Unowned old record" });
  });

  it("does not overwrite a cloud metadata stub", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.cacheNewBrains([{ id: "cloud", title: "Public cloud brain" }]);
    await expect(idb.saveBrainWithNodes(ownedBrain("cloud"), [], owner)).rejects.toThrow(/unverified account/i);
    expect(await idb.get("brains", "cloud")).toMatchObject({ __cloudMetadataOnly: true });
  });

  it("does not overwrite another account's local brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("other", "local-user-b"), [], "local-user-b");
    await expect(idb.saveBrainWithNodes(ownedBrain("other"), [], owner)).rejects.toThrow(/another or unverified account/i);
    expect(await idb.get("brains", "other")).toEqual(ownedBrain("other", "local-user-b"));
  });

  it("caches cloud metadata only when it does not overwrite a local record", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [], owner);
    await idb.put("brains", { ...ownedBrain("b1"), title: "Offline edit" });
    await idb.cacheNewBrains([{ id: "b1", title: "Old cloud" }, { id: "b2", title: "New cloud" }]);
    expect(await idb.get("brains", "b1")).toEqual({ ...ownedBrain("b1"), title: "Offline edit" });
    expect(await idb.get("brains", "b2")).toEqual({ id: "b2", title: "New cloud", __cloudMetadataOnly: true });
  });

  it("deletes only the active account's brain and its nodes", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [ownedNode("n1", "b1")], owner);
    await idb.saveBrainWithNodes(ownedBrain("b2", "local-user-b"), [ownedNode("n2", "b2", "local-user-b")], "local-user-b");
    await expect(idb.deleteBrainWithNodes("b2", owner)).rejects.toThrow(/not found/i);
    await idb.deleteBrainWithNodes("b1", owner);
    expect(await idb.get("brains", "b1")).toBeUndefined();
    expect(await idb.get("nodes", "n1")).toBeUndefined();
    expect(await idb.get("nodes", "n2")).toEqual(ownedNode("n2", "b2", "local-user-b"));
  });

  it("preserves a node with a conflicting explicit owner during Brain deletion", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("owned"), [ownedNode("owned-node", "owned")], owner);
    await idb.putStrict("nodes", { id: "foreign-node", brain_id: "owned", localOwnerId: "local-user-b" });
    await idb.deleteBrainWithNodes("owned", owner);
    expect(await idb.get("brains", "owned")).toBeUndefined();
    expect(await idb.get("nodes", "owned-node")).toBeUndefined();
    expect(await idb.get("nodes", "foreign-node")).toEqual({ id: "foreign-node", brain_id: "owned", localOwnerId: "local-user-b" });
  });

  it("does not delete legacy unowned brains", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", { id: "legacy", title: "Unowned" });
    await expect(idb.deleteBrainWithNodes("legacy", owner)).rejects.toThrow(/not found/i);
    expect(await idb.get("brains", "legacy")).toEqual({ id: "legacy", title: "Unowned" });
  });

  it("clears only explicitly owned local records and their brain nodes", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("alice-brain"), [ownedNode("alice-node", "alice-brain")], owner);
    await idb.saveBrainWithNodes(ownedBrain("bob-brain", "local-user-b"), [ownedNode("bob-node", "bob-brain")], "local-user-b");
    await idb.putStrict("brains", { id: "legacy-brain", title: "Legacy" });
    await idb.putStrict("nodes", { id: "legacy-node", brain_id: "legacy-brain" });
    await idb.putStrict("posts", { id: "alice-post", localOwnerId: owner, content: "mine" });
    await idb.putStrict("posts", { id: "bob-post", localOwnerId: "local-user-b", content: "other" });
    await idb.putStrict("stories", { id: "alice-story", userId: owner, expiresAt: Date.now() + 1000 });
    await idb.putStrict("stories", { id: "bob-story", userId: "local-user-b", expiresAt: Date.now() + 1000 });
    await idb.putStrict("comments", { id: "alice-comment", localOwnerId: owner });
    await idb.putStrict("comments", { id: "legacy-comment" });
    await idb.putStrict("habits", { id: "alice-habit", authorId: owner });
    await idb.putStrict("habits", { id: "bob-habit", authorId: "local-user-b" });
    await idb.putStrict("reputation", { id: "me", localOwnerId: owner, xp: 10 });

    const result = await idb.clearOwnedLocalData(owner);
    expect(result.brains).toBe(1);
    expect(result.nodes).toBe(1);
    expect(result.posts).toBe(1);
    expect(result.stories).toBe(1);
    expect(result.comments).toBe(1);
    expect(result.habits).toBe(1);
    expect(result.reputation).toBe(1);
    expect(await idb.get("brains", "alice-brain")).toBeUndefined();
    expect(await idb.get("nodes", "alice-node")).toBeUndefined();
    expect(await idb.get("posts", "alice-post")).toBeUndefined();
    expect(await idb.get("stories", "alice-story")).toBeUndefined();
    expect(await idb.get("comments", "alice-comment")).toBeUndefined();
    expect(await idb.get("habits", "alice-habit")).toBeUndefined();
    expect(await idb.get("reputation", "me")).toBeUndefined();
    expect(await idb.get("brains", "bob-brain")).toBeDefined();
    expect(await idb.get("nodes", "bob-node")).toBeDefined();
    expect(await idb.get("posts", "bob-post")).toBeDefined();
    expect(await idb.get("stories", "bob-story")).toBeDefined();
    expect(await idb.get("habits", "bob-habit")).toBeDefined();
    expect(await idb.get("brains", "legacy-brain")).toBeDefined();
    expect(await idb.get("nodes", "legacy-node")).toBeDefined();
    expect(await idb.get("comments", "legacy-comment")).toBeDefined();
  });

  it("requires an account owner before clearing local data", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.clearOwnedLocalData("")).rejects.toThrow(/owner/i);
  });

  it("clears the parity-owned stores only for the active account", async () => {
    // Regression: Saved (Phase 2) and its neighbouring feature stores carry an
    // explicit owner field, but the older clearOwnedLocalData list predated
    // them. "Clear local browser data" promised to remove owned records while
    // silently keeping saves, collections, pathways and challenge attempts.
    vi.stubGlobal("indexedDB", new IDBFactory());
    const other = "local-user-b";
    await idb.putStrict("saved_posts", { id: `${owner}:p1`, ownerId: owner, postId: "p1", savedAt: 1, snapshot: { content: "mine", createdAt: 1 } });
    await idb.putStrict("saved_posts", { id: `${other}:p1`, ownerId: other, postId: "p1", savedAt: 1, snapshot: { content: "theirs", createdAt: 1 } });
    await idb.putStrict("boards", { id: "board-a", ownerId: owner, name: "Mine", createdAt: 1 });
    await idb.putStrict("boards", { id: "board-b", ownerId: other, name: "Theirs", createdAt: 1 });
    await idb.putStrict("pins", { id: "pin-a", boardId: "board-a", postId: "p1", ownerId: owner, createdAt: 1 });
    await idb.putStrict("pins", { id: "pin-b", boardId: "board-b", postId: "p1", ownerId: other, createdAt: 1 });
    await idb.putStrict("pathways", { id: "path-a", authorId: owner, title: "Mine" });
    await idb.putStrict("pathways", { id: "path-b", authorId: other, title: "Theirs" });
    await idb.putStrict("daily_challenges", { id: "challenge-a", localOwnerId: owner, dateString: "2026-12-18" });
    await idb.putStrict("daily_challenges", { id: "challenge-b", localOwnerId: other, dateString: "2026-12-18" });
    await idb.putStrict("user_challenge_attempts", { id: `${owner}_c1`, userId: owner, challengeId: "c1" });
    await idb.putStrict("user_challenge_attempts", { id: `${other}_c1`, userId: other, challengeId: "c1" });
    // Unowned legacy rows in these stores must survive, as everywhere else.
    await idb.putStrict("boards", { id: "board-legacy", name: "Legacy" });
    await idb.putStrict("pathways", { id: "path-legacy", title: "Legacy" });

    const result = await idb.clearOwnedLocalData(owner);

    expect(result.saved_posts).toBe(1);
    expect(result.boards).toBe(1);
    expect(result.pins).toBe(1);
    expect(result.pathways).toBe(1);
    expect(result.daily_challenges).toBe(1);
    expect(result.user_challenge_attempts).toBe(1);
    expect(await idb.get("saved_posts", `${owner}:p1`)).toBeUndefined();
    expect(await idb.get("boards", "board-a")).toBeUndefined();
    expect(await idb.get("pins", "pin-a")).toBeUndefined();
    expect(await idb.get("pathways", "path-a")).toBeUndefined();
    expect(await idb.get("daily_challenges", "challenge-a")).toBeUndefined();
    expect(await idb.get("user_challenge_attempts", `${owner}_c1`)).toBeUndefined();
    // Another account's records and unowned legacy rows are preserved.
    expect(await idb.get("saved_posts", `${other}:p1`)).toBeDefined();
    expect(await idb.get("boards", "board-b")).toBeDefined();
    expect(await idb.get("pins", "pin-b")).toBeDefined();
    expect(await idb.get("pathways", "path-b")).toBeDefined();
    expect(await idb.get("daily_challenges", "challenge-b")).toBeDefined();
    expect(await idb.get("user_challenge_attempts", `${other}_c1`)).toBeDefined();
    expect(await idb.get("boards", "board-legacy")).toBeDefined();
    expect(await idb.get("pathways", "path-legacy")).toBeDefined();
  });

  it("clears owned branches, skills, sessions and library entries by their real owner field", async () => {
    // These four stores carry an owner under a non-obvious field (or, for
    // branches, inherit it from the parent Brain). Before this fix, "Clear
    // local browser data" left them behind for the account that owned them.
    vi.stubGlobal("indexedDB", new IDBFactory());
    const other = "local-user-b";
    await idb.saveBrainWithNodes({ id: "brain-a", title: "Mine", localOwnerId: owner }, [], owner);
    await idb.saveBrainWithNodes({ id: "brain-b", title: "Theirs", localOwnerId: other }, [], other);
    await idb.putStrict("branches", { id: "branch-a", brain_id: "brain-a", name: "main", isMain: true, created_at: 1 });
    await idb.putStrict("branches", { id: "branch-b", brain_id: "brain-b", name: "main", isMain: true, created_at: 1 });
    // An orphan branch with no owned parent Brain must survive.
    await idb.putStrict("branches", { id: "branch-orphan", brain_id: "brain-missing", name: "main", isMain: true, created_at: 1 });
    await idb.putStrict("skills", { id: "skill-a", title: "Mine", localOwnerId: owner, sourceBrainId: "brain-a" });
    await idb.putStrict("skills", { id: "skill-b", title: "Theirs", localOwnerId: other, sourceBrainId: "brain-b" });
    await idb.putStrict("skills", { id: "skill-legacy", title: "Legacy" });
    await idb.putStrict("realtime_sessions", { id: "session-a", title: "Mine", hostUserId: owner } as never);
    await idb.putStrict("realtime_sessions", { id: "session-b", title: "Theirs", hostUserId: other } as never);
    await idb.putStrict("library_entries", { id: "entry-a", roomId: "r1", curatedBy: owner } as never);
    await idb.putStrict("library_entries", { id: "entry-b", roomId: "r1", curatedBy: other } as never);

    const result = await idb.clearOwnedLocalData(owner);

    expect(result.branches).toBe(1);
    expect(result.skills).toBe(1);
    expect(result.realtime_sessions).toBe(1);
    expect(result.library_entries).toBe(1);
    expect(await idb.get("branches", "branch-a")).toBeUndefined();
    expect(await idb.get("skills", "skill-a")).toBeUndefined();
    expect(await idb.get("realtime_sessions", "session-a")).toBeUndefined();
    expect(await idb.get("library_entries", "entry-a")).toBeUndefined();
    // The other account's rows, unowned legacy skills and orphan branches stay.
    expect(await idb.get("branches", "branch-b")).toBeDefined();
    expect(await idb.get("branches", "branch-orphan")).toBeDefined();
    expect(await idb.get("skills", "skill-b")).toBeDefined();
    expect(await idb.get("skills", "skill-legacy")).toBeDefined();
    expect(await idb.get("realtime_sessions", "session-b")).toBeDefined();
    expect(await idb.get("library_entries", "entry-b")).toBeDefined();
  });

  it("rejects blocked storage for save and delete", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(idb.saveBrainWithNodes(ownedBrain("b1"), [], owner)).rejects.toMatchObject({ name: "SecurityError" });
    await expect(idb.deleteBrainWithNodes("b1", owner)).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("can retry after a synchronous database-open failure", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("blocked", "SecurityError"); } });
    await expect(openDB()).rejects.toMatchObject({ name: "SecurityError" });
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(openDB()).resolves.toBeDefined();
  });
});

describe("authoritative single-record writes", () => {
  it("persists a post and rejects invalid values", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("posts", { id: "p1", content: "saved" });
    expect(await idb.get("posts", "p1")).toEqual({ id: "p1", content: "saved" });
    await expect(idb.putStrict("posts", { id: "p2", fn: () => {} })).rejects.toThrow();
    expect(await idb.get("posts", "p2")).toBeUndefined();
  });
  it("rejects when storage is unavailable rather than claiming success", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(idb.putStrict("posts", { id: "p1" })).rejects.toMatchObject({ name: "SecurityError" });
  });
});
