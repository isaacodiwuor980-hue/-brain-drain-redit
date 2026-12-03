import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { collectLocalBrainExport } from "./brain-local-export";

const alice = "local-user-a";
const bob = "local-user-b";
const brain = (id: string, owner = alice, title = id) => ({ id, localOwnerId: owner, title });
const node = (id: string, brain_id: string, localOwnerId = alice) => ({ id, brain_id, localOwnerId });

afterEach(() => { resetDBConnection(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("account-scoped local Brain export", () => {
  it("exports only the active account's brains and their nodes", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(brain("a1"), [node("na1", "a1")], alice);
    await idb.saveBrainWithNodes(brain("b1", bob), [node("nb1", "b1")], bob);
    await idb.putStrict("brains", { id: "legacy", title: "Unowned legacy" });
    await idb.putStrict("nodes", { id: "legacy-node", brain_id: "legacy" });

    const result = await collectLocalBrainExport(undefined, alice);
    expect(result.brains).toEqual([brain("a1")]);
    expect(result.nodes).toEqual([node("na1", "a1")]);
    expect(result.notice).toMatch(/active account/i);
    expect(result.notice).toMatch(/unowned legacy records/i);
    expect(result.notice).toMatch(/not a complete backup/i);
  });

  it("rejects an unreadable store rather than producing a partial export", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const read = vi.spyOn(idb, "readBrainExportSnapshot");
    read.mockRejectedValue(new Error("blocked"));
    await expect(collectLocalBrainExport(undefined, alice)).rejects.toThrow("blocked");
  });

  it("exports one owned brain and its own nodes only", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(brain("b1", alice, "one"), [node("n1", "b1")], alice);
    await idb.saveBrainWithNodes(brain("b2", alice, "two"), [node("n2", "b2")], alice);
    await idb.saveBrainWithNodes(brain("b3", bob), [node("n3", "b3")], bob);
    const result = await collectLocalBrainExport("b1", alice);
    expect(result.brains).toEqual([brain("b1", alice, "one")]);
    expect(result.nodes).toEqual([node("n1", "b1")]);
  });

  it("refuses missing, unowned, other-account and cloud-stub records", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", { id: "legacy", title: "Unowned" });
    await idb.cacheNewBrains([{ id: "stub", title: "Cloud metadata" }]);
    await idb.saveBrainWithNodes(brain("b1", bob), [node("n1", "b1")], bob);
    await expect(collectLocalBrainExport("missing", alice)).rejects.toThrow(/unavailable/i);
    await expect(collectLocalBrainExport("legacy", alice)).rejects.toThrow(/unavailable/i);
    await expect(collectLocalBrainExport("stub", alice)).rejects.toThrow(/unavailable/i);
    await expect(collectLocalBrainExport("b1", alice)).rejects.toThrow(/unavailable/i);
  });

  it("requires an authenticated local owner before exporting", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(collectLocalBrainExport(undefined, "")).rejects.toThrow(/sign in or continue as a guest/i);
  });

  it("rejects blocked local storage instead of returning an empty export", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(collectLocalBrainExport(undefined, alice)).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("reads brains and nodes before a concurrent atomic update takes effect", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(brain("b1", alice, "old"), [{ ...node("n1", "b1"), text: "old" }], alice);
    const snapshot = collectLocalBrainExport("b1", alice);
    const save = idb.saveBrainWithNodes(brain("b1", alice, "new"), [{ ...node("n1", "b1"), text: "new" }], alice);
    const result = await snapshot;
    await save;
    expect(result.brains[0]).toMatchObject({ title: "old" });
    expect(result.nodes[0]).toMatchObject({ text: "old" });
  });
});
