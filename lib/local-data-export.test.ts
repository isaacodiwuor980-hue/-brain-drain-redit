import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { collectLocalExport, LOCAL_EXPORT_STORES } from "./local-data-export";

afterEach(() => { resetDBConnection(); vi.unstubAllGlobals(); });

describe("account-scoped local browser export", () => {
  it("exports only explicitly owned records for the active account", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes({ id: "brain-a", title: "Alice", localOwnerId: "alice" }, [], "alice");
    await idb.saveBrainWithNodes({ id: "brain-b", title: "Bob", localOwnerId: "bob" }, [], "bob");
    await idb.putStrict("missions", { id: "mission-a", title: "Mine", localOwnerId: "alice" });
    await idb.putStrict("missions", { id: "mission-b", title: "Other", localOwnerId: "bob" });
    await idb.putStrict("missions", { id: "mission-legacy", title: "Legacy" });
    await idb.putStrict("comments", { id: "comment-a", localOwnerId: "alice", content: "private local reply" });
    await idb.putStrict("comments", { id: "comment-b", localOwnerId: "bob", content: "other account reply" });
    await idb.putStrict("habits", { id: "habit-a", authorId: "alice", newRoutine: "walk" });
    await idb.putStrict("habits", { id: "habit-b", authorId: "bob", newRoutine: "run" });
    await idb.putStrict("xp_events", { id: "xp-a", localOwnerId: "alice", xpGained: 10, createdAt: 1 });
    await idb.putStrict("xp_events", { id: "xp-b", localOwnerId: "bob", xpGained: 20, createdAt: 2 });
    await idb.putStrict("reputation", { id: "me", localOwnerId: "alice", xp: 10 });

    const result = await collectLocalExport("alice");
    expect(result.data.brains).toEqual([{ id: "brain-a", title: "Alice", localOwnerId: "alice" }]);
    expect(result.data.nodes).toEqual([]);
    expect(result.data.missions).toEqual([{ id: "mission-a", title: "Mine", localOwnerId: "alice" }]);
    expect(result.data.comments).toEqual([{ id: "comment-a", localOwnerId: "alice", content: "private local reply" }]);
    expect(result.data.habits).toEqual([{ id: "habit-a", authorId: "alice", newRoutine: "walk" }]);
    expect(result.data.xp_events).toEqual([{ id: "xp-a", localOwnerId: "alice", xpGained: 10, createdAt: 1 }]);
    expect(result.data.reputation).toEqual([{ id: "me", localOwnerId: "alice", xp: 10 }]);
    expect(result.includedStores).toEqual(["brains", "nodes", ...LOCAL_EXPORT_STORES, "reputation"]);
    expect(result.notice).toMatch(/explicit owner match/i);
    expect(result.notice).toMatch(/unowned legacy data/i);
    expect(result.notice).toMatch(/not a complete account export/i);
    expect(JSON.stringify(result)).not.toContain("other account reply");
    expect(JSON.stringify(result)).not.toContain("Legacy");
  });

  it("requires a verified local owner", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(collectLocalExport("")).rejects.toThrow(/owner/i);
  });

  it("rejects failed or nonexistent store reads rather than pretending empty data", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.getAllStrict("no-such-store")).rejects.toThrow();
    resetDBConnection();
    vi.stubGlobal("indexedDB", undefined);
    await expect(collectLocalExport("alice")).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("rejects a partial export if one listed store cannot be read", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const original = idb.getAllStrict.bind(idb);
    vi.spyOn(idb, "getAllStrict").mockImplementation(async (store: string) => {
      if (store === "messages") throw new Error("message store blocked");
      return original(store);
    });
    await expect(collectLocalExport("alice")).rejects.toThrow("message store blocked");
  });
});
