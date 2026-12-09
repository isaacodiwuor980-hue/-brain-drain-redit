import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

const makeBranch = (id: string, name: string, brain_id = "brain-1", isMain = false) => ({
  id,
  brain_id,
  name,
  isMain,
  created_at: 1,
});

const makeNode = (id: string, brain_id: string, branch_id?: string) => ({
  id,
  brain_id,
  branch_id,
  node_type: "question" as const,
  question_text: id,
});

describe("atomic local Brain branch persistence", () => {
  it("saves a branch and all forked nodes together", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const branch = makeBranch("feature-id", "feature/solver");
    const nodes = [
      makeNode("feature-node-1", "brain-1", "feature-id"),
      makeNode("feature-node-2", "brain-1", "feature-id"),
    ];

    await idb.saveLocalBrainBranch(branch, nodes);

    expect(await idb.get("branches", branch.id)).toEqual(branch);
    expect(await idb.get("nodes", "feature-node-1")).toEqual(nodes[0]);
    expect(await idb.get("nodes", "feature-node-2")).toEqual(nodes[1]);
  });

  it("rolls back the branch if a forked node cannot be cloned", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const branch = makeBranch("feature-id", "feature/solver");
    const invalid = { ...makeNode("bad-node", "brain-1", "feature-id"), invalid: () => undefined };

    await expect(idb.saveLocalBrainBranch(branch, [invalid])).rejects.toThrow();
    expect(await idb.get("branches", branch.id)).toBeUndefined();
    expect(await idb.get("nodes", "bad-node")).toBeUndefined();
  });

  it("rejects duplicate branch names case-insensitively within one Brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveLocalBrainBranch(makeBranch("one", "feature/solver"), []);
    await expect(idb.saveLocalBrainBranch(makeBranch("two", "FEATURE/SOLVER"), [])).rejects.toThrow(/already exists/i);
    expect(await idb.get("branches", "two")).toBeUndefined();
  });

  it("deletes one branch and its forked nodes without touching main or other branches", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const main = makeBranch("main-id", "main", "brain-1", true);
    const feature = makeBranch("feature-id", "feature/solver");
    const another = makeBranch("another-id", "feature/research");
    await idb.putStrict("branches", main);
    await idb.putStrict("branches", feature);
    await idb.putStrict("branches", another);
    await idb.putStrict("nodes", makeNode("main-node", "brain-1"));
    await idb.putStrict("nodes", makeNode("feature-node", "brain-1", feature.id));
    await idb.putStrict("nodes", makeNode("another-node", "brain-1", another.id));

    await idb.deleteLocalBrainBranch(feature.id, "brain-1", "main");

    expect(await idb.get("branches", feature.id)).toBeUndefined();
    expect(await idb.get("nodes", "feature-node")).toBeUndefined();
    expect(await idb.get("branches", main.id)).toEqual(main);
    expect(await idb.get("nodes", "main-node")).toBeDefined();
    expect(await idb.get("branches", another.id)).toEqual(another);
    expect(await idb.get("nodes", "another-node")).toBeDefined();
  });

  it("refuses to delete the default or active branch", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("branches", makeBranch("main-id", "main", "brain-1", true));
    await idb.putStrict("branches", makeBranch("work-id", "work"));

    await expect(idb.deleteLocalBrainBranch("main-id", "brain-1", "main")).rejects.toThrow(/default or active/i);
    await expect(idb.deleteLocalBrainBranch("work-id", "brain-1", "work")).rejects.toThrow(/default or active/i);
    expect(await idb.get("branches", "main-id")).toBeDefined();
    expect(await idb.get("branches", "work-id")).toBeDefined();
  });

  it("renames a branch and rejects a duplicate name without overwriting other records", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const first = makeBranch("first", "analysis");
    const second = makeBranch("second", "research");
    await idb.putStrict("branches", first);
    await idb.putStrict("branches", second);

    await idb.renameLocalBrainBranch(first.id, "brain-1", "analysis/final");
    expect(await idb.get("branches", first.id)).toMatchObject({ name: "analysis/final" });
    await expect(idb.renameLocalBrainBranch(first.id, "brain-1", "RESEARCH")).rejects.toThrow(/already exists/i);
    expect(await idb.get("branches", second.id)).toEqual(second);
  });

  it("sets one default branch without changing another Brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const main = makeBranch("main", "main", "brain-1", true);
    const feature = makeBranch("feature", "feature", "brain-1", false);
    const otherMain = makeBranch("other-main", "main", "brain-2", true);
    await idb.putStrict("branches", main);
    await idb.putStrict("branches", feature);
    await idb.putStrict("branches", otherMain);

    await idb.setLocalBrainDefaultBranch("brain-1", "feature");

    expect(await idb.get("branches", "main")).toMatchObject({ isMain: false });
    expect(await idb.get("branches", "feature")).toMatchObject({ isMain: true });
    expect(await idb.get("branches", "other-main")).toEqual(otherMain);
  });
});
