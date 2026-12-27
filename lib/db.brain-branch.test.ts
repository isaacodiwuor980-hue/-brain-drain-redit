import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { brainContentFingerprint, FROZEN_MESSAGE, saveBrainGuardedBranch } from "./brain-freeze";
import type { Brain, Node } from "./types";

afterEach(() => {
  resetDBConnection();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const OWNER_ID = "owner-1";

const makeBrain = (root_node_id: string | null = null) => ({
  id: "brain-1",
  localOwnerId: OWNER_ID,
  title: "Branch test Brain",
  root_node_id,
});

const makeBranch = (id: string, name: string, brain_id = "brain-1", isMain = false) => ({
  id,
  brain_id,
  name,
  isMain,
  created_at: 1,
});

const makeNode = (
  id: string,
  brain_id: string,
  branch_id: string | undefined,
  edges: { if_true_node_id?: string | null; if_false_node_id?: string | null } = {},
) => ({
  id,
  brain_id,
  branch_id,
  node_type: "question" as const,
  question_text: id,
  localOwnerId: OWNER_ID,
  if_true_node_id: edges.if_true_node_id ?? null,
  if_false_node_id: edges.if_false_node_id ?? null,
});

describe("atomic local Brain branch persistence", () => {
  it("seeds only one default branch when concurrent tabs open the same Brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-root"));

    const [first, second] = await Promise.all([
      idb.ensureLocalBrainDefaultBranch("brain-1", OWNER_ID, {
        id: "main-first", brain_id: "brain-1", name: "main", isMain: true,
        root_node_id: "main-root", created_at: 1,
      }),
      idb.ensureLocalBrainDefaultBranch("brain-1", OWNER_ID, {
        id: "main-second", brain_id: "brain-1", name: "main", isMain: true,
        root_node_id: "main-root", created_at: 2,
      }),
    ]);

    expect(first.id).toBe(second.id);
    expect(first.name).toBe("main");
    expect(first.isMain).toBe(true);
    const branches = await idb.getAllByIndex<Record<string, unknown>>("branches", "brain_id", "brain-1");
    expect(branches).toHaveLength(1);
    expect(branches[0]?.id).toBe(first.id);
  });

  it("does not seed a main branch for another account", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", { ...makeBrain(), localOwnerId: "another-owner" });
    await expect(idb.ensureLocalBrainDefaultBranch("brain-1", OWNER_ID, {
      id: "main-first", brain_id: "brain-1", name: "main", isMain: true, created_at: 1,
    })).rejects.toThrow(/another or unverified account/i);
    expect(await idb.getAllByIndex("branches", "brain_id", "brain-1")).toEqual([]);
  });

  it("forks the default branch and remaps graph edges in one transaction", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-root"));
    const main = makeBranch("main-id", "main", "brain-1", true);
    await idb.putStrict("branches", main);
    await idb.putStrict("nodes", makeNode("main-root", "brain-1", undefined, {
      if_true_node_id: "main-yes",
      if_false_node_id: "outside-branch",
    }));
    await idb.putStrict("nodes", makeNode("main-yes", "brain-1", "main-id"));
    await idb.putStrict("nodes", makeNode("outside-branch", "brain-1", "other-branch"));

    const result = await idb.forkLocalBrainBranch({ ...makeBranch("feature-id", "feature/solver"), root_node_id: "main-root" }, OWNER_ID);

    expect(result.branch).toMatchObject({
      id: "feature-id",
      name: "feature/solver",
      parent_branch_id: "main-id",
      root_node_id: expect.any(String),
    });
    expect(result.copiedNodeCount).toBe(2);
    const all = await idb.getAllByIndex<Record<string, unknown>>("nodes", "brain_id", "brain-1");
    const forked = all.filter((node) => node.branch_id === "feature-id");
    expect(forked).toHaveLength(2);
    const root = forked.find((node) => node.forked_from_node_id === "main-root");
    const answer = forked.find((node) => node.forked_from_node_id === "main-yes");
    expect(root).toBeDefined();
    expect(answer).toBeDefined();
    expect(root?.if_true_node_id).toBe(answer?.id);
    expect(result.branch.root_node_id).toBe(root?.id);
    expect(root?.if_false_node_id).toBeNull();
    expect(await idb.get("branches", "main-id")).toEqual(main);
    expect(await idb.get("nodes", "main-root")).toBeDefined();
  });

  it("forks from the selected default branch rather than always copying main", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("research-node"));
    await idb.putStrict("branches", makeBranch("main-id", "main", "brain-1", false));
    await idb.putStrict("branches", makeBranch("default-id", "research", "brain-1", true));
    await idb.putStrict("nodes", makeNode("main-node", "brain-1", "main-id"));
    await idb.putStrict("nodes", makeNode("research-node", "brain-1", "default-id"));

    const result = await idb.forkLocalBrainBranch({ ...makeBranch("feature-id", "analysis"), root_node_id: "research-node" }, OWNER_ID);

    expect(result.branch.parent_branch_id).toBe("default-id");
    const all = await idb.getAllByIndex<Record<string, unknown>>("nodes", "brain_id", "brain-1");
    expect(all.filter((node) => node.branch_id === "feature-id").map((node) => node.forked_from_node_id)).toEqual(["research-node"]);
  });

  it("does not persist a partial branch if a node ID collision aborts the transaction", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    const main = makeBranch("main-id", "main", "brain-1", true);
    await idb.putStrict("brains", makeBrain("first"));
    await idb.putStrict("branches", main);
    await idb.putStrict("nodes", makeNode("first", "brain-1", "main-id"));
    await idb.putStrict("nodes", makeNode("second", "brain-1", "main-id"));

    await expect(idb.forkLocalBrainBranch(makeBranch("feature-id", "feature"), OWNER_ID)).rejects.toThrow();
    expect(await idb.get("branches", "feature-id")).toBeUndefined();
    const nodes = await idb.getAllByIndex<Record<string, unknown>>("nodes", "brain_id", "brain-1");
    expect(nodes).toHaveLength(2);
    expect(nodes.every((node) => node.branch_id === "main-id")).toBe(true);
  });

  it("rejects duplicate branch names case-insensitively within one Brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-node"));
    await idb.putStrict("branches", makeBranch("main-id", "main", "brain-1", true));
    await idb.putStrict("nodes", makeNode("main-node", "brain-1", "main-id"));
    await idb.forkLocalBrainBranch(makeBranch("one", "feature/solver"), OWNER_ID);
    await expect(idb.forkLocalBrainBranch(makeBranch("two", "FEATURE/SOLVER"), OWNER_ID)).rejects.toThrow(/already exists/i);
    expect(await idb.get("branches", "two")).toBeUndefined();
  });

  it("refuses to fork if branches exist but no default is selected", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain());
    await idb.putStrict("branches", makeBranch("work-id", "work", "brain-1", false));
    await expect(idb.forkLocalBrainBranch(makeBranch("new-id", "new"), OWNER_ID)).rejects.toThrow(/no default branch/i);
    expect(await idb.get("branches", "new-id")).toBeUndefined();
  });

  it("deletes one branch and its forked nodes without touching main or other branches", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const main = makeBranch("main-id", "main", "brain-1", true);
    const feature = makeBranch("feature-id", "feature/solver");
    const another = makeBranch("another-id", "feature/research");
    await idb.putStrict("brains", makeBrain("main-node"));
    await idb.putStrict("branches", main);
    await idb.putStrict("branches", feature);
    await idb.putStrict("branches", another);
    await idb.putStrict("nodes", makeNode("main-node", "brain-1", "main-id"));
    await idb.putStrict("nodes", makeNode("feature-node", "brain-1", feature.id));
    await idb.putStrict("nodes", makeNode("legacy-feature-node", "brain-1", feature.name));
    await idb.putStrict("nodes", makeNode("another-node", "brain-1", another.id));

    await idb.deleteLocalBrainBranch(feature.id, "brain-1", "main", OWNER_ID);

    expect(await idb.get("branches", feature.id)).toBeUndefined();
    expect(await idb.get("nodes", "feature-node")).toBeUndefined();
    expect(await idb.get("nodes", "legacy-feature-node")).toBeUndefined();
    expect(await idb.get("branches", main.id)).toEqual(main);
    expect(await idb.get("nodes", "main-node")).toBeDefined();
    expect(await idb.get("branches", another.id)).toEqual(another);
    expect(await idb.get("nodes", "another-node")).toBeDefined();
  });

  it("refuses to delete the default or active branch", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-node"));
    await idb.putStrict("branches", makeBranch("main-id", "main", "brain-1", true));
    await idb.putStrict("branches", makeBranch("work-id", "work"));

    await expect(idb.deleteLocalBrainBranch("main-id", "brain-1", "main", OWNER_ID)).rejects.toThrow(/default or active/i);
    await expect(idb.deleteLocalBrainBranch("work-id", "brain-1", "work", OWNER_ID)).rejects.toThrow(/default or active/i);
    expect(await idb.get("branches", "main-id")).toBeDefined();
    expect(await idb.get("branches", "work-id")).toBeDefined();
  });

  it("renames a branch and rejects a duplicate name without overwriting other records", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain());
    const first = makeBranch("first", "analysis");
    const second = makeBranch("second", "research");
    await idb.putStrict("nodes", makeNode("legacy-named-node", "brain-1", "analysis"));
    await idb.putStrict("branches", first);
    await idb.putStrict("branches", second);

    await idb.renameLocalBrainBranch(first.id, "brain-1", "analysis/final", OWNER_ID);
    expect(await idb.get("branches", first.id)).toMatchObject({ name: "analysis/final" });
    expect(await idb.get("nodes", "legacy-named-node")).toMatchObject({ branch_id: first.id });
    await expect(idb.renameLocalBrainBranch(first.id, "brain-1", "RESEARCH", OWNER_ID)).rejects.toThrow(/already exists/i);
    expect(await idb.get("branches", second.id)).toEqual(second);
  });

  it("reads and saves only the selected owner-scoped branch snapshot", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-root"));
    await idb.putStrict("branches", { ...makeBranch("main-id", "main", "brain-1", true), root_node_id: "main-root" });
    await idb.putStrict("branches", { ...makeBranch("feature-id", "analysis"), root_node_id: "feature-root" });
    await idb.putStrict("nodes", makeNode("main-root", "brain-1", undefined));
    await idb.putStrict("nodes", makeNode("feature-root", "brain-1", "feature-id"));

    const before = await idb.readLocalBrainBranchSnapshot("brain-1", "feature-id", OWNER_ID);
    expect(before.rootNodeId).toBe("feature-root");
    expect(before.nodes.map((node) => node.id)).toEqual(["feature-root"]);

    const edited = makeNode("feature-root-edited", "brain-1", "feature-id");
    await idb.saveLocalBrainBranchSnapshot("brain-1", "feature-id", OWNER_ID, [edited], edited.id);

    const afterFeature = await idb.readLocalBrainBranchSnapshot("brain-1", "feature-id", OWNER_ID);
    const afterMain = await idb.readLocalBrainBranchSnapshot("brain-1", "main-id", OWNER_ID);
    expect(afterFeature.nodes.map((node) => node.id)).toEqual(["feature-root-edited"]);
    expect(afterFeature.rootNodeId).toBe("feature-root-edited");
    expect(afterMain.nodes.map((node) => node.id)).toEqual(["main-root"]);
    expect(await idb.get("nodes", "feature-root")).toBeUndefined();
  });

  it("keeps nested branch node data stable while the database opens", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-root"));
    await idb.putStrict("branches", makeBranch("main-id", "main", "brain-1", true));
    await idb.putStrict("branches", makeBranch("feature-id", "analysis"));

    const edited = {
      ...makeNode("feature-root-edited", "brain-1", "feature-id"),
      attachments: [{ type: "html" as const, name: "original", data: "<p>original</p>", size: 1 }],
      position: { nested: { value: 1 } },
    };
    const saving = idb.saveLocalBrainBranchSnapshot(
      "brain-1", "feature-id", OWNER_ID, [edited], edited.id,
    );
    edited.id = "mutated-node";
    edited.brain_id = "other-brain";
    edited.attachments[0].name = "mutated";
    edited.position.nested.value = 2;
    await saving;

    expect(await idb.get<Node>("nodes", "feature-root-edited")).toMatchObject({
      id: "feature-root-edited",
      brain_id: "brain-1",
      attachments: [{ name: "original" }],
      position: { nested: { value: 1 } },
    });
    expect(await idb.get("nodes", "mutated-node")).toBeUndefined();
  });

  it("rejects branch content edits through the guarded freeze gate", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const originalNode = makeNode("main-root", "brain-1", undefined);
    const frozenBrain: Brain = {
      ...makeBrain("main-root"),
      category: "",
      description: "",
      created_at: 1,
      releaseImmutability: true,
    };
    frozenBrain.releasedFingerprint = brainContentFingerprint(frozenBrain, [originalNode]);
    await idb.putStrict("brains", frozenBrain);
    await idb.putStrict("branches", {
      ...makeBranch("main-id", "main", "brain-1", true),
      root_node_id: "main-root",
    });
    await idb.putStrict("nodes", originalNode);

    await expect(saveBrainGuardedBranch(
      frozenBrain,
      "main-id",
      [{ ...originalNode, question_text: "changed while frozen" }],
      "main-root",
      OWNER_ID,
    )).rejects.toThrow(FROZEN_MESSAGE);

    expect(await idb.get<Node>("nodes", "main-root")).toMatchObject({
      question_text: "main-root",
    });
  });

  it("rejects a branch snapshot that collides with a different branch or another owner", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-root"));
    await idb.putStrict("branches", { ...makeBranch("main-id", "main", "brain-1", true), root_node_id: "main-root" });
    await idb.putStrict("branches", makeBranch("feature-id", "analysis"));
    await idb.putStrict("nodes", makeNode("main-root", "brain-1", undefined));
    await idb.putStrict("nodes", makeNode("feature-root", "brain-1", "feature-id"));

    await expect(idb.saveLocalBrainBranchSnapshot(
      "brain-1", "feature-id", OWNER_ID, [makeNode("main-root", "brain-1", "feature-id")], "main-root",
    )).rejects.toThrow(/different local branch/i);
    await expect(idb.readLocalBrainBranchSnapshot("brain-1", "feature-id", "another-owner"))
      .rejects.toThrow(/another or unverified account/i);
    await expect(idb.saveLocalBrainBranchSnapshot(
      "brain-1", "feature-id", OWNER_ID, [{ ...makeNode("new-foreign-node", "brain-1", "feature-id"), localOwnerId: "another-owner" }], "new-foreign-node",
    )).rejects.toThrow(/invalid node or root references/i);
    expect(await idb.get("nodes", "main-root")).toBeDefined();
  });

  it("sets one default branch without changing another Brain", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("main-node"));
    const main = makeBranch("main", "main", "brain-1", true);
    const feature = makeBranch("feature", "feature", "brain-1", false);
    const otherMain = makeBranch("other-main", "main", "brain-2", true);
    await idb.putStrict("branches", main);
    await idb.putStrict("branches", feature);
    await idb.putStrict("branches", otherMain);

    await idb.setLocalBrainDefaultBranch("brain-1", "feature", OWNER_ID);

    expect(await idb.get("branches", "main")).toMatchObject({ isMain: false });
    expect(await idb.get("branches", "feature")).toMatchObject({ isMain: true });
    expect(await idb.get("branches", "other-main")).toEqual(otherMain);
  });

  it("rejects branch operations when the Brain or branch is missing instead of resolving silently", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.saveLocalBrainBranchSnapshot("missing-brain", "missing-branch", OWNER_ID, [], null))
      .rejects.toThrow(/not found/i);
    await expect(idb.deleteLocalBrainBranch("missing-branch", "missing-brain", "main", OWNER_ID))
      .rejects.toThrow(/not found/i);
    await expect(idb.renameLocalBrainBranch("missing-branch", "missing-brain", "new-name", OWNER_ID))
      .rejects.toThrow(/not found/i);
    await expect(idb.setLocalBrainDefaultBranch("missing-brain", "main", OWNER_ID))
      .rejects.toThrow(/not found/i);
  });

  it("cascades Brain deletion to owned branches and pull requests without touching other Brains", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.putStrict("brains", makeBrain("n1"));
    await idb.putStrict("brains", { id: "brain-2", localOwnerId: OWNER_ID, title: "Other" });
    await idb.putStrict("nodes", makeNode("n1", "brain-1", "b1-main"));
    await idb.putStrict("branches", makeBranch("b1-main", "main", "brain-1", true));
    await idb.putStrict("branches", makeBranch("b2-main", "main", "brain-2", true));
    await idb.putStrict("pull_requests", { id: "pr-1", brain_id: "brain-1", status: "open" });
    await idb.putStrict("pull_requests", { id: "pr-2", brain_id: "brain-2", status: "open" });

    await idb.deleteBrainWithNodes("brain-1", OWNER_ID);

    expect(await idb.get("branches", "b1-main")).toBeUndefined();
    expect(await idb.get("pull_requests", "pr-1")).toBeUndefined();
    expect(await idb.get("branches", "b2-main")).toBeDefined();
    expect(await idb.get("pull_requests", "pr-2")).toBeDefined();
  });
});
