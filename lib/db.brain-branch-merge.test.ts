import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { nodeFingerprint, type MergeNode } from "./brain-branch-merge";

/**
 * The merge at the storage layer: what reaches IndexedDB, and — more importantly —
 * what does not when the merge reports a conflict. Every test asserts on the
 * stored rows afterwards, so a "conflict" that quietly wrote half a graph fails.
 */

const OWNER = "owner-1";
const BRAIN = "brain-1";

const question = (id: string, text: string, edges: Record<string, string | null> = {}) => ({
  id,
  brain_id: BRAIN,
  node_type: "question" as const,
  question_text: text,
  localOwnerId: OWNER,
  if_true_node_id: edges.if_true_node_id ?? null,
  if_false_node_id: edges.if_false_node_id ?? null,
});

const outcome = (id: string, text: string) => ({
  id,
  brain_id: BRAIN,
  node_type: "outcome" as const,
  result_text: text,
  localOwnerId: OWNER,
});

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  resetDBConnection();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Seed a main branch with two nodes and a fork of it, returning the fork's ids. */
async function seedFork(options: { baseline?: boolean } = {}) {
  const mainQuestion = question("m-q", "Is the patient stable?", { if_true_node_id: "m-o" });
  const mainOutcome = outcome("m-o", "Escalate now");

  await idb.putStrict("brains", {
    id: BRAIN,
    localOwnerId: OWNER,
    title: "Merge test Brain",
    root_node_id: "m-q",
  });
  await idb.putStrict("branches", {
    id: "main",
    brain_id: BRAIN,
    name: "main",
    isMain: true,
    created_at: 1,
    root_node_id: "m-q",
  });
  await idb.putStrict("branches", {
    id: "fork",
    brain_id: BRAIN,
    name: "feature/triage",
    isMain: false,
    created_at: 2,
    root_node_id: "f-q",
    parent_branch_id: "main",
    ...(options.baseline === false
      ? {}
      : {
          baseline_node_fingerprints: {
            "f-q": nodeFingerprint(mainQuestion as unknown as MergeNode),
            "f-o": nodeFingerprint(mainOutcome as unknown as MergeNode),
          },
        }),
  });
  await idb.putStrict("nodes", { ...mainQuestion, branch_id: "main" });
  await idb.putStrict("nodes", { ...mainOutcome, branch_id: "main" });
  await idb.putStrict("nodes", {
    ...question("f-q", "Is the patient stable?", { if_true_node_id: "f-o" }),
    branch_id: "fork",
    forked_from_node_id: "m-q",
  });
  await idb.putStrict("nodes", {
    ...outcome("f-o", "Escalate now"),
    branch_id: "fork",
    forked_from_node_id: "m-o",
  });
}

const nodesOf = async (branchId: string) =>
  (await idb.getAllByIndex<Record<string, unknown>>("nodes", "brain_id", BRAIN)).filter(
    (node) => node.branch_id === branchId,
  );

describe("merging a local branch", () => {
  it("writes the branch's edit onto main and keeps the main ids", async () => {
    await seedFork();
    await idb.putStrict("nodes", {
      ...question("f-q", "Is the airway open?", { if_true_node_id: "f-o" }),
      branch_id: "fork",
      forked_from_node_id: "m-q",
    });

    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER);

    expect(result.status).toBe("merged");
    expect(result.conflicts).toEqual([]);
    const mainNodes = await nodesOf("main");
    expect(mainNodes.map((node) => node.id).sort()).toEqual(["m-o", "m-q"]);
    expect(mainNodes.find((node) => node.id === "m-q")?.question_text).toBe("Is the airway open?");
    // The fork is left untouched, so the review copy still exists.
    expect(await nodesOf("fork")).toHaveLength(2);
  });

  it("copies a branch-only node onto main under a new id and rewires the answers", async () => {
    await seedFork();
    await idb.putStrict("nodes", {
      ...outcome("f-new", "Ask the registrar"),
      branch_id: "fork",
    });
    await idb.putStrict("nodes", {
      ...question("f-q", "Is the patient stable?", {
        if_true_node_id: "f-new",
        if_false_node_id: "f-o",
      }),
      branch_id: "fork",
      forked_from_node_id: "m-q",
    });

    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER);
    expect(result.status).toBe("merged");

    const mainNodes = await nodesOf("main");
    expect(mainNodes).toHaveLength(3);
    const added = mainNodes.find((node) => node.question_text === undefined && node.id !== "m-o");
    expect(added).toBeTruthy();
    expect(added?.id).not.toBe("f-new");
    const mergedQuestion = mainNodes.find((node) => node.id === "m-q");
    expect(mergedQuestion?.if_true_node_id).toBe(added?.id);
    expect(mergedQuestion?.if_false_node_id).toBe("m-o");
  });

  it("writes nothing when the merge reports a conflict", async () => {
    await seedFork();
    // Both sides changed the same outcome differently.
    await idb.putStrict("nodes", {
      ...outcome("f-o", "Call the registrar"),
      branch_id: "fork",
      forked_from_node_id: "m-o",
    });
    await idb.putStrict("nodes", { ...outcome("m-o", "Call the consultant"), branch_id: "main" });

    const before = await nodesOf("main");
    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER);

    expect(result.status).toBe("conflicts");
    expect(result.conflicts[0]).toMatchObject({ kind: "both_changed", nodeId: "f-o" });
    expect(await nodesOf("main")).toEqual(before);
  });

  it("reports a fork with no baseline as a conflict instead of overwriting main", async () => {
    await seedFork({ baseline: false });
    await idb.putStrict("nodes", {
      ...question("f-q", "Is the airway open?", { if_true_node_id: "f-o" }),
      branch_id: "fork",
      forked_from_node_id: "m-q",
    });

    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER);

    expect(result.status).toBe("conflicts");
    expect(result.conflicts[0].detail).toMatch(/before merge baselines were recorded/u);
    expect((await nodesOf("main")).find((node) => node.id === "m-q")?.question_text).toBe(
      "Is the patient stable?",
    );
  });

  it("refuses another account, a missing branch and merging a branch into itself", async () => {
    await seedFork();

    await expect(idb.mergeLocalBrainBranch(BRAIN, "fork", "someone-else")).rejects.toThrow(
      /another or unverified account/u,
    );
    await expect(idb.mergeLocalBrainBranch(BRAIN, "missing", OWNER)).rejects.toThrow(
      /not part of this Brain/u,
    );
    await expect(idb.mergeLocalBrainBranch(BRAIN, "main", OWNER, "main")).rejects.toThrow(
      /different branch/u,
    );
    await expect(idb.mergeLocalBrainBranch(BRAIN, "main", OWNER, "fork", {
      deleteSource: true,
    })).rejects.toThrow(/default branch cannot be deleted/u);
  });

  it("records a fork baseline so the next merge can tell the sides apart", async () => {
    await seedFork();
    await idb.deleteLocalBrainBranch("fork", BRAIN, "main", OWNER);

    await idb.forkLocalBrainBranch(
      { id: "fork-2", brain_id: BRAIN, name: "feature/second", created_at: 3, isMain: false },
      OWNER,
    );

    const branches = await idb.getAllByIndex<{
      id: string;
      baseline_node_fingerprints?: Record<string, string>;
    }>("branches", "brain_id", BRAIN);
    const created = branches.find((branch) => branch.id === "fork-2");
    expect(created?.baseline_node_fingerprints).toBeTruthy();
    expect(Object.keys(created?.baseline_node_fingerprints ?? {})).toHaveLength(2);
  });
});

describe("strategy-aware transactional merges", () => {
  it("squashes the reviewed snapshot, records one PR, and consumes the source atomically", async () => {
    await seedFork();
    await idb.putStrict("nodes", { ...outcome("m-only", "Main gained after fork"), branch_id: "main" });

    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER, "main", {
      strategy: "squash",
      deleteSource: true,
      recordPullRequest: true,
    });

    expect(result.status).toBe("merged");
    expect(result.strategy).toBe("squash");
    expect(result.pullRequest).toMatchObject({ id: "merge-pr-fork", status: "merged" });
    expect((await nodesOf("main")).map((node) => node.id).sort()).toEqual(["m-o", "m-q"]);
    expect(await nodesOf("fork")).toEqual([]);
    expect(await idb.get("branches", "fork")).toBeUndefined();
    expect(await idb.get("pull_requests", "merge-pr-fork")).toMatchObject({ id: "merge-pr-fork" });
  });

  it("rebase consumes the source without inventing a PR record", async () => {
    await seedFork();
    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER, "main", {
      strategy: "rebase",
      deleteSource: true,
      recordPullRequest: false,
    });
    expect(result.status).toBe("merged");
    expect(result.strategy).toBe("rebase");
    expect(result.pullRequest).toBeUndefined();
    expect(await idb.get("pull_requests", "merge-pr-fork")).toBeUndefined();
    expect(await idb.get("branches", "fork")).toBeUndefined();
  });

  it("rolls back content, source cleanup, and PR recording when a strategy conflict is found", async () => {
    await seedFork();
    await idb.putStrict("nodes", {
      ...outcome("f-o", "Call the registrar"), branch_id: "fork", forked_from_node_id: "m-o",
    });
    await idb.putStrict("nodes", {
      ...outcome("m-o", "Call the consultant"), branch_id: "main",
    });
    const beforeMain = await nodesOf("main");
    const beforeSource = await nodesOf("fork");

    const result = await idb.mergeLocalBrainBranch(BRAIN, "fork", OWNER, "main", {
      strategy: "squash",
      deleteSource: true,
      recordPullRequest: true,
    });

    expect(result.status).toBe("conflicts");
    expect(await nodesOf("main")).toEqual(beforeMain);
    expect(await nodesOf("fork")).toEqual(beforeSource);
    expect(await idb.get("branches", "fork")).toBeDefined();
    expect(await idb.get("pull_requests", "merge-pr-fork")).toBeUndefined();
  });
});
