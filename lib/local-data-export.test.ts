import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { collectLocalExport, LOCAL_EXPORT_STORES } from "./local-data-export";

afterEach(() => { resetDBConnection(); vi.unstubAllGlobals(); });

describe("account-scoped local browser export", () => {
  it("states the exclusions the Settings button implies", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const result = await collectLocalExport("alice");

    // "Export selected local data" must not read as a full backup: the payload
    // itself names what it leaves out, including posts and private settings.
    expect(result.scope).toBe("active-account-owned-local-records-only");
    expect(result.notice).toMatch(/not a complete account export or backup/i);
    expect(result.notice).toMatch(/excludes/i);
    expect(result.notice).toMatch(/posts/i);
    expect(result.notice).toMatch(/private settings/i);
    expect(result.includedStores).not.toContain("posts");
  });


  it("exports only explicitly owned records for the active account", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes({ id: "brain-a", title: "Alice", localOwnerId: "alice" }, [], "alice");
    await idb.saveBrainWithNodes({ id: "brain-b", title: "Bob", localOwnerId: "bob" }, [], "bob");
    await idb.putStrict("missions", { id: "mission-a", title: "Mine", localOwnerId: "alice" });
    await idb.putStrict("missions", { id: "mission-b", title: "Other", localOwnerId: "bob" });
    await idb.putStrict("missions", { id: "mission-legacy", title: "Legacy" });
    await idb.putStrict("missions", { id: "mission-sample", title: "Master React Architecture", description: "Development sample: preview", localOwnerId: "alice" });
    await idb.putStrict("milestones", { id: "milestone-a", missionId: "mission-a", localOwnerId: "alice", title: "My milestone" });
    await idb.putStrict("milestones", { id: "milestone-sample", missionId: "mission-sample", localOwnerId: "alice", title: "Sample milestone" });
    await idb.putStrict("communities", { id: "c1", name: "AI Safety", localOwnerId: "alice" });
    await idb.putStrict("communities", { id: "community-sample", name: "Preview", localOwnerId: "alice", isDevelopmentSample: true });
    await idb.putStrict("conversations", { id: "conv-1", localOwnerId: "alice", lastMessage: "sample" });
    await idb.putStrict("conversations", { id: "conversation-a", localOwnerId: "alice", lastMessage: "mine" });
    await idb.putStrict("messages", { id: "msg-1", conversationId: "conv-1", localOwnerId: "alice", content: "sample" });
    await idb.putStrict("messages", { id: "message-sample", conversationId: "conversation-a", localOwnerId: "alice", content: "sample", isDevelopmentSample: true });
    await idb.putStrict("messages", { id: "message-a", conversationId: "conversation-a", localOwnerId: "alice", content: "mine" });
    await idb.putStrict("notifications", { id: "notif-1", localOwnerId: "alice", content: "sample" });
    await idb.putStrict("notifications", { id: "notification-sample", localOwnerId: "alice", content: "sample", isDevelopmentSample: true });
    await idb.putStrict("notifications", { id: "notification-a", localOwnerId: "alice", content: "mine" });
    await idb.putStrict("comments", { id: "comment-a", localOwnerId: "alice", content: "private local reply" });
    await idb.putStrict("comments", { id: "comment-b", localOwnerId: "bob", content: "other account reply" });
    await idb.putStrict("habits", { id: "habit-a", authorId: "alice", newRoutine: "walk" });
    await idb.putStrict("habits", { id: "habit-b", authorId: "bob", newRoutine: "run" });
    await idb.putStrict("xp_events", { id: "xp-a", localOwnerId: "alice", xpGained: 10, createdAt: 1 });
    await idb.putStrict("xp_events", { id: "xp-b", localOwnerId: "bob", xpGained: 20, createdAt: 2 });
    await idb.putStrict("reputation", { id: "me", localOwnerId: "alice", xp: 10 });
    await idb.putStrict("branches", { id: "branch-a", brain_id: "brain-a" });
    await idb.putStrict("branches", { id: "branch-b", brain_id: "brain-b" });
    await idb.putStrict("skills", { id: "skill-a", localOwnerId: "alice", title: "Mine" });
    await idb.putStrict("skills", { id: "skill-b", localOwnerId: "bob", title: "Other" });
    await idb.putStrict("skills", { id: "skill-legacy", title: "Unowned" });
    await idb.putStrict("realtime_sessions", { id: "session-a", hostUserId: "alice" } as never);
    await idb.putStrict("realtime_sessions", { id: "session-b", hostUserId: "bob" } as never);
    await idb.putStrict("library_entries", { id: "entry-a", curatedBy: "alice" } as never);
    await idb.putStrict("library_entries", { id: "entry-b", curatedBy: "bob" } as never);
    await idb.putStrict("boards", { id: "board-a", ownerId: "alice", name: "Mine", createdAt: 1 });
    await idb.putStrict("boards", { id: "board-b", ownerId: "bob", name: "Other", createdAt: 2 });
    await idb.putStrict("pins", { id: "pin-a", ownerId: "alice", boardId: "board-a", postId: "post-a", createdAt: 1 });
    await idb.putStrict("pins", { id: "pin-b", ownerId: "bob", boardId: "board-b", postId: "post-b", createdAt: 2 });
    await idb.putStrict("pathways", { id: "path-a", authorId: "alice", title: "Mine" });
    await idb.putStrict("pathways", { id: "path-b", authorId: "bob", title: "Other" });
    await idb.putStrict("daily_challenges", { id: "daily-a", localOwnerId: "alice", title: "Mine" });
    await idb.putStrict("daily_challenges", { id: "daily-b", localOwnerId: "bob", title: "Other" });
    await idb.putStrict("user_challenge_attempts", { id: "attempt-a", userId: "alice" });
    await idb.putStrict("user_challenge_attempts", { id: "attempt-b", userId: "bob" });

    const result = await collectLocalExport("alice");
    expect(result.data.brains).toEqual([{ id: "brain-a", title: "Alice", localOwnerId: "alice" }]);
    expect(result.data.nodes).toEqual([]);
    expect(result.data.missions).toEqual([{ id: "mission-a", title: "Mine", localOwnerId: "alice" }]);
    expect(result.data.milestones).toEqual([{ id: "milestone-a", missionId: "mission-a", localOwnerId: "alice", title: "My milestone" }]);
    expect(result.data.communities).toEqual([]);
    expect(result.data.conversations).toEqual([{ id: "conversation-a", localOwnerId: "alice", lastMessage: "mine" }]);
    expect(result.data.messages).toEqual([{ id: "message-a", conversationId: "conversation-a", localOwnerId: "alice", content: "mine" }]);
    expect(result.data.notifications).toEqual([{ id: "notification-a", localOwnerId: "alice", content: "mine" }]);
    expect(result.data.comments).toEqual([{ id: "comment-a", localOwnerId: "alice", content: "private local reply" }]);
    expect(result.data.habits).toEqual([{ id: "habit-a", authorId: "alice", newRoutine: "walk" }]);
    expect(result.data.xp_events).toEqual([{ id: "xp-a", localOwnerId: "alice", xpGained: 10, createdAt: 1 }]);
    expect(result.data.reputation).toEqual([{ id: "me", localOwnerId: "alice", xp: 10 }]);
    expect(result.data.branches).toEqual([{ id: "branch-a", brain_id: "brain-a" }]);
    expect(result.data.skills).toEqual([{ id: "skill-a", localOwnerId: "alice", title: "Mine" }]);
    expect(result.data.realtime_sessions).toEqual([{ id: "session-a", hostUserId: "alice" }]);
    expect(result.data.library_entries).toEqual([{ id: "entry-a", curatedBy: "alice" }]);
    expect(result.data.boards).toEqual([{ id: "board-a", ownerId: "alice", name: "Mine", createdAt: 1 }]);
    expect(result.data.pins).toEqual([{ id: "pin-a", ownerId: "alice", boardId: "board-a", postId: "post-a", createdAt: 1 }]);
    expect(result.data.pathways).toEqual([{ id: "path-a", authorId: "alice", title: "Mine" }]);
    expect(result.data.daily_challenges).toEqual([{ id: "daily-a", localOwnerId: "alice", title: "Mine" }]);
    expect(result.data.user_challenge_attempts).toEqual([{ id: "attempt-a", userId: "alice" }]);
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
