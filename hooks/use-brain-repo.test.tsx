/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  getStrict: vi.fn(),
  getAllStrict: vi.fn(),
  putStrict: vi.fn(),
  mergeLocalBrainBranch: vi.fn(),
  readLocalBrainBranchSnapshot: vi.fn(),
  forkLocalBrainBranch: vi.fn(),
  deleteLocalBrainBranch: vi.fn(),
  renameLocalBrainBranch: vi.fn(),
  setLocalBrainDefaultBranch: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));

import { useBrainRepo } from "./use-brain-repo";

let latest: ReturnType<typeof useBrainRepo>;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

function Probe({ brainId, ownerId }: { brainId: string; ownerId: string }) {
  const value = useBrainRepo(brainId, ownerId);
  useEffect(() => {
    latest = value;
  }, [value]);
  return null;
}

async function mount(brainId = "cloud-brain", ownerId = "owner-1") {
  await act(async () => {
    root.render(<Probe brainId={brainId} ownerId={ownerId} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mock.getStrict.mockReset();
  mock.getAllStrict.mockReset();
  mock.putStrict.mockReset();
  mock.mergeLocalBrainBranch.mockReset();
  mock.readLocalBrainBranchSnapshot.mockReset();
  mock.forkLocalBrainBranch.mockReset();
  mock.deleteLocalBrainBranch.mockReset();
  mock.renameLocalBrainBranch.mockReset();
  mock.setLocalBrainDefaultBranch.mockReset();
  mock.getAllStrict.mockResolvedValue([]);
  mock.putStrict.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("local Brain branch registry ownership", () => {
  it("keeps cloud-only Brains readable without creating a local branch registry", async () => {
    mock.getStrict.mockResolvedValue(undefined);

    await mount();

    expect(latest.isLocalBrain).toBe(false);
    expect(latest.loadError).toBeNull();
    expect(latest.branches).toEqual([]);
    expect(latest.activeBranchId).toBe("");
    expect(mock.getAllStrict).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not create a local branch registry for another account's cloud stub", async () => {
    mock.getStrict.mockResolvedValue({
      id: "cloud-brain",
      localOwnerId: "different-owner",
      __cloudMetadataOnly: true,
    });

    await mount();

    expect(latest.isLocalBrain).toBe(false);
    expect(latest.loadError).toBeNull();
    expect(latest.branches).toEqual([]);
    expect(mock.getAllStrict).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });
});

describe("local branch merge safety (deep-debug 2026-12-18)", () => {
  const mainBranch = { id: "b-main", brain_id: "cloud-brain", name: "main", isMain: true, created_at: 1 };
  const featureBranch = { id: "b-feat", brain_id: "cloud-brain", name: "feature", isMain: false, created_at: 2 };
  const mainSnap = {
    brain: { id: "cloud-brain", localOwnerId: "owner-1" },
    nodes: [{ id: "m1", brain_id: "cloud-brain", node_type: "question", question_text: "main one" }],
    rootNodeId: "m1",
  };
  const featureSnap = {
    brain: { id: "cloud-brain", localOwnerId: "owner-1" },
    nodes: [
      { id: "f1", brain_id: "cloud-brain", node_type: "question", question_text: "edited", forked_from_node_id: "m1" },
    ],
    rootNodeId: "f1",
  };

  const mountLocalRepo = async () => {
    mock.getStrict.mockResolvedValue({ id: "cloud-brain", localOwnerId: "owner-1" });
    mock.getAllStrict.mockImplementation(async (store: string) =>
      store === "branches" ? [mainBranch, featureBranch] : [],
    );
    mock.readLocalBrainBranchSnapshot.mockImplementation(async (_b: string, branchId: string) =>
      branchId === "b-main" ? mainSnap : featureSnap,
    );
    mock.mergeLocalBrainBranch.mockResolvedValue({
      status: "merged",
      summary: { added: 1, updated: 1, unchanged: 0, keptFromMain: 0 },
      conflicts: [],
      strategy: "merge-commits",
      pullRequest: {
        id: "merge-pr-b-feat",
        brain_id: "cloud-brain",
        title: "Merge feature into main",
        description: "Local merge",
        source_branch: "feature",
        target_branch: "main",
        status: "merged",
        created_at: 1,
        merged_at: 1,
      },
    });
    await mount();
    await act(async () => {
      latest.switchBranch("feature");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  it("uses one transaction and switches to main after a successful merge", async () => {
    await mountLocalRepo();
    expect(latest.activeBranch).toBe("feature");

    await act(async () => {
      await latest.mergeBranch("b-feat", "merge-commits");
    });

    expect(mock.mergeLocalBrainBranch).toHaveBeenCalledWith(
      "cloud-brain", "b-feat", "owner-1", "b-main",
      { strategy: "merge-commits", deleteSource: true, recordPullRequest: true },
    );
    expect(mock.deleteLocalBrainBranch).not.toHaveBeenCalled();
    expect(latest.activeBranch).toBe("main");
    expect(latest.branches.map((b) => b.id)).toEqual(["b-main"]);
  });

  it("keeps the deterministic PR in the transaction result without a second write", async () => {
    await mountLocalRepo();
    await act(async () => {
      await latest.mergeBranch("b-feat", "merge-commits");
    });
    expect(mock.putStrict).not.toHaveBeenCalledWith("pull_requests", expect.anything());
    expect(latest.pullRequests.map((pr) => pr.id)).toEqual(["merge-pr-b-feat"]);
    expect(mock.mergeLocalBrainBranch).toHaveBeenCalledWith(
      "cloud-brain", "b-feat", "owner-1", "b-main",
      expect.objectContaining({ recordPullRequest: true }),
    );
  });

  it("keeps the branch and active session when the transaction rejects an empty squash", async () => {
    await mountLocalRepo();
    mock.mergeLocalBrainBranch.mockRejectedValue(new Error("This branch has no nodes to merge."));
    await expect(
      (async () => {
        await act(async () => {
          await latest.mergeBranch("b-feat", "squash");
        });
      })(),
    ).rejects.toThrow("no nodes to merge");
    expect(latest.activeBranch).toBe("feature");
    expect(latest.branches.map((b) => b.id)).toEqual(["b-main", "b-feat"]);
    expect(mock.deleteLocalBrainBranch).not.toHaveBeenCalled();
  });

  it("does not update registry state when the transaction reports conflicts", async () => {
    await mountLocalRepo();
    mock.mergeLocalBrainBranch.mockResolvedValue({
      status: "conflicts",
      summary: { added: 0, updated: 0, unchanged: 0, keptFromMain: 0 },
      conflicts: [{ kind: "both_changed", nodeId: "f1", detail: "Both sides changed" }],
      strategy: "merge-commits",
    });
    await act(async () => {
      await latest.mergeBranch("b-feat", "merge-commits");
    });
    expect(latest.activeBranch).toBe("feature");
    expect(latest.branches.map((b) => b.id)).toEqual(["b-main", "b-feat"]);
    expect(latest.pullRequests).toEqual([]);
  });
});
