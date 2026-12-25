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

  it("clears every owned branch, skill, session and library row without touching another account", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const other = "local-user-b";
    await idb.saveBrainWithNodes(ownedBrain("brain-a"), [], owner);
    await idb.saveBrainWithNodes(ownedBrain("brain-b", other), [], other);
    await idb.putStrict("branches", { id: "branch-a", brain_id: "brain-a", name: "main" });
    await idb.putStrict("branches", { id: "branch-b", brain_id: "brain-b", name: "main" });
    await idb.putStrict("branches", { id: "branch-orphan", brain_id: "missing", name: "main" });
    await idb.putStrict("skills", { id: "skill-a", localOwnerId: owner, title: "Mine" });
    await idb.putStrict("skills", { id: "skill-b", localOwnerId: other, title: "Theirs" });
    await idb.putStrict("skills", { id: "skill-legacy", title: "Unowned legacy" });
    await idb.putStrict("realtime_sessions", { id: "session-a", hostUserId: owner } as never);
    await idb.putStrict("realtime_sessions", { id: "session-b", hostUserId: other } as never);
    await idb.putStrict("library_entries", { id: "entry-a", curatedBy: owner } as never);
    await idb.putStrict("library_entries", { id: "entry-b", curatedBy: other } as never);
    await idb.putStrict("boards", { id: "board-a", ownerId: owner });
    await idb.putStrict("boards", { id: "board-b", ownerId: other });
    await idb.putStrict("pins", { id: "pin-a", ownerId: owner, boardId: "board-a" });
    await idb.putStrict("pins", { id: "pin-b", ownerId: other, boardId: "board-b" });
    await idb.putStrict("pathways", { id: "path-a", authorId: owner });
    await idb.putStrict("pathways", { id: "path-b", authorId: other });
    await idb.putStrict("daily_challenges", { id: "daily-a", localOwnerId: owner });
    await idb.putStrict("daily_challenges", { id: "daily-b", localOwnerId: other });
    await idb.putStrict("user_challenge_attempts", { id: "attempt-a", userId: owner });
    await idb.putStrict("user_challenge_attempts", { id: "attempt-b", userId: other });

    const removed = await idb.clearOwnedLocalData(owner);

    expect(removed.branches).toBe(1);
    expect(removed.skills).toBe(1);
    expect(removed.realtime_sessions).toBe(1);
    expect(removed.library_entries).toBe(1);
    expect(removed.boards).toBe(1);
    expect(removed.pins).toBe(1);
    expect(removed.pathways).toBe(1);
    expect(removed.daily_challenges).toBe(1);
    expect(removed.user_challenge_attempts).toBe(1);
    for (const [store, id] of [
      ["branches", "branch-a"], ["skills", "skill-a"], ["realtime_sessions", "session-a"],
      ["library_entries", "entry-a"], ["boards", "board-a"], ["pins", "pin-a"],
      ["pathways", "path-a"], ["daily_challenges", "daily-a"], ["user_challenge_attempts", "attempt-a"],
    ] as const) {
      expect(await idb.get(store, id)).toBeUndefined();
    }
    for (const [store, id] of [
      ["branches", "branch-b"], ["branches", "branch-orphan"], ["skills", "skill-b"],
      ["skills", "skill-legacy"], ["realtime_sessions", "session-b"], ["library_entries", "entry-b"],
      ["boards", "board-b"], ["pins", "pin-b"], ["pathways", "path-b"],
      ["daily_challenges", "daily-b"], ["user_challenge_attempts", "attempt-b"],
    ] as const) {
      expect(await idb.get(store, id)).toBeDefined();
    }
  });

  it("requires an account owner before clearing local data", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.clearOwnedLocalData("")).rejects.toThrow(/owner/i);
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

describe("owner-checked Brain metadata updates", () => {
  it("updates an owned Brain without changing its identity or owner", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [], owner);
    const updated = await idb.updateOwnedBrain("b1", owner, (current) => ({
      ...current,
      title: "Updated locally",
      isFavorite: true,
    }));
    expect(updated).toMatchObject({ id: "b1", title: "Updated locally", localOwnerId: owner, isFavorite: true });
    expect(await idb.get("brains", "b1")).toMatchObject({ title: "Updated locally", localOwnerId: owner });
  });

  it("preserves foreign, unowned and cloud rows when an update is attempted", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("foreign", "local-user-b"), [], "local-user-b");
    await idb.putStrict("brains", { id: "legacy", title: "Legacy" });
    await idb.cacheNewBrains([{ id: "cloud", title: "Cloud" }]);
    for (const id of ["foreign", "legacy", "cloud", "missing"]) {
      await expect(idb.updateOwnedBrain(id, owner, (current) => ({ ...current, title: "attacker-controlled" }))).rejects.toThrow();
    }
    expect(await idb.get("brains", "foreign")).toEqual(ownedBrain("foreign", "local-user-b"));
    expect(await idb.get("brains", "legacy")).toEqual({ id: "legacy", title: "Legacy" });
    expect(await idb.get("brains", "cloud")).toMatchObject({ __cloudMetadataOnly: true, title: "Cloud" });
  });

  it("rejects an update that tries to change the owner or storage fails closed", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [], owner);
    await expect(idb.updateOwnedBrain("b1", owner, (current) => ({
      ...current,
      localOwnerId: "local-user-b",
    }))).rejects.toThrow(/ownership/i);
    expect(await idb.get("brains", "b1")).toEqual(ownedBrain("b1"));
    resetDBConnection();
    vi.stubGlobal("indexedDB", undefined);
    await expect(idb.updateOwnedBrain("b1", owner, (current) => current)).rejects.toMatchObject({ name: "SecurityError" });
  });
});

describe("owner-checked Brain branch metadata updates", () => {
  it("updates an owned branch and preserves foreign or mismatched rows", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [], owner);
    await idb.saveBrainWithNodes(ownedBrain("b2", "local-user-b"), [], "local-user-b");
    await idb.putStrict("branches", { id: "branch-1", brain_id: "b1", name: "main", tags: [] });
    await idb.putStrict("branches", { id: "branch-2", brain_id: "b2", name: "main", tags: [] });
    await idb.putStrict("branches", { id: "foreign-branch", brain_id: "b1", name: "foreign", localOwnerId: "local-user-b", tags: [] });

    const updated = await idb.updateOwnedBrainBranch<{ id: string; brain_id: string; name: string; tags?: string[] }>(
      "b1", "branch-1", owner, (current) => ({ ...current, tags: ["reviewed"] }),
    );
    expect(updated.tags).toEqual(["reviewed"]);
    expect(await idb.get("branches", "branch-1")).toMatchObject({ tags: ["reviewed"] });

    for (const [brainId, branchId] of [["b2", "branch-2"], ["b1", "branch-2"], ["b1", "foreign-branch"]] as const) {
      await expect(idb.updateOwnedBrainBranch(brainId, branchId, owner, (current) => ({ ...current, name: "attacker" }))).rejects.toThrow();
    }
    expect(await idb.get("branches", "branch-2")).toMatchObject({ name: "main", tags: [] });
    expect(await idb.get("branches", "foreign-branch")).toMatchObject({ name: "foreign", localOwnerId: "local-user-b" });
  });

  it("rolls back an owner-changing branch update", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(ownedBrain("b1"), [], owner);
    await idb.putStrict("branches", { id: "branch-1", brain_id: "b1", name: "main", localOwnerId: owner });
    await expect(idb.updateOwnedBrainBranch("b1", "branch-1", owner, (current) => ({
      ...current,
      localOwnerId: "local-user-b",
    }))).rejects.toThrow(/ownership/i);
    expect(await idb.get("branches", "branch-1")).toMatchObject({ localOwnerId: owner, name: "main" });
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
