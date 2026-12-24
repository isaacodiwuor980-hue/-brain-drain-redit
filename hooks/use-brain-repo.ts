import { useState, useEffect, useCallback } from "react";
import type { Brain, BrainVersion, Branch, Node, PullRequest } from "@/lib/types";
import { computeMergePlan, type MergePlan, type MergeStrategy } from "@/lib/branch-merge";
import { idb } from "@/lib/db";

/**
 * Device-local Brain repository metadata. Branch nodes and root pointers are
 * persisted separately from cloud collaboration; no local branch is exposed
 * as a server branch or a recoverable commit.
 */
export function useBrainRepo(brainId: string, ownerId: string) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [versions, setVersions] = useState<BrainVersion[]>([]);
  const [pullRequests, setPullRequests] = useState<PullRequest[]>([]);
  const [activeBranch, setActiveBranch] = useState("main");
  const [activeBranchId, setActiveBranchId] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLocalBrain, setIsLocalBrain] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setBranches([]);
      setPullRequests([]);
      setActiveBranch("main");
      setActiveBranchId("");
      setLoadError(null);
      setIsLocalBrain(false);
      setVersions([]);
      if (!brainId || !ownerId) return;

      try {
        const brain = await idb.getStrict<Brain & { __cloudMetadataOnly?: boolean }>("brains", brainId);
        if (cancelled) return;
        if (!brain || brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          // A Brain without a locally owned record is read-only here. The
          // drawer's API loader decides whether the requested cloud Brain is
          // actually visible; this hook must not block that valid read path.
          setBranches([]);
          setPullRequests([]);
          setActiveBranchId("");
          setLoadError(null);
          setIsLocalBrain(false);
          return;
        }
        setIsLocalBrain(true);

        const allBranches = await idb.getAllStrict<Branch>("branches");
        let brainBranches = allBranches.filter((item) => item.brain_id === brainId);
        if (cancelled) return;

        if (brainBranches.length === 0) {
          await idb.ensureLocalBrainDefaultBranch<Brain, Branch>(brainId, ownerId, {
            id: crypto.randomUUID(),
            brain_id: brainId,
            name: "main",
            isMain: true,
            root_node_id: brain.root_node_id ?? null,
            created_at: Date.now(),
          });
          if (cancelled) return;
          const refreshedBranches = await idb.getAllStrict<Branch>("branches");
          brainBranches = refreshedBranches.filter((item) => item.brain_id === brainId);
        }

        if (cancelled) return;
        setBranches(brainBranches);
        let preferred = brainBranches.find((item) => item.isMain) ??
          brainBranches.find((item) => item.name === "main");
        if (!preferred) {
          setLoadError("No default local branch is configured. Choose a default branch in Branch Settings before creating or editing a branch.");
        } else {
          if (!preferred.isMain) {
            await idb.setLocalBrainDefaultBranch(brainId, preferred.name, ownerId);
            if (cancelled) return;
            preferred = { ...preferred, isMain: true, root_node_id: preferred.root_node_id ?? brain.root_node_id ?? null };
            brainBranches = brainBranches.map((item) => item.id === preferred!.id ? preferred! : { ...item, isMain: false });
          }
          setBranches(brainBranches);
          setActiveBranch(preferred.name);
          setActiveBranchId(preferred.id);
        }

        const allPRs = await idb.getAllStrict<PullRequest>("pull_requests");
        if (cancelled) return;
        setPullRequests(allPRs.filter((item) => item.brain_id === brainId));

        // Commits are not persisted yet. Do not fabricate version history.
        setVersions([]);
      } catch (error) {
        if (!cancelled) {
          setBranches([]);
          setActiveBranchId("");
          setLoadError(error instanceof Error ? error.message : "Could not load local Brain branches.");
        }
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [brainId, ownerId]);

  const createBranch = useCallback(async (name: string) => {
    if (!brainId || !ownerId) throw new Error("A Brain and verified local owner are required.");
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      throw new Error("Branch names must contain 1–80 characters.");
    }
    const base = branches.find((item) => item.isMain);
    if (!base) throw new Error("Choose a default branch before creating a fork.");
    const snapshot = await idb.readLocalBrainBranchSnapshot<Brain, Branch, import("@/lib/types").Node>(
      brainId, base.id, ownerId,
    );
    const newBranch: Branch = {
      id: crypto.randomUUID(),
      brain_id: brainId,
      name: cleanName,
      isMain: false,
      root_node_id: snapshot.rootNodeId,
      created_at: Date.now(),
    };
    const result = await idb.forkLocalBrainBranch(newBranch, ownerId);
    setBranches((previous) => [...previous, result.branch]);
  }, [brainId, ownerId, branches]);

  const switchBranch = useCallback((idOrName: string) => {
    const target = branches.find((item) => item.id === idOrName || item.name === idOrName);
    if (!target) return;
    setActiveBranch(target.name);
    setActiveBranchId(target.id);
  }, [branches]);

  const deleteBranch = useCallback(async (id: string) => {
    if (!ownerId) throw new Error("A verified local owner is required.");
    await idb.deleteLocalBrainBranch(id, brainId, activeBranch, ownerId);
    setBranches((previous) => previous.filter((item) => item.id !== id));
  }, [brainId, activeBranch, ownerId]);

  const renameBranch = useCallback(async (id: string, name: string) => {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      throw new Error("Branch names must contain 1–80 characters.");
    }
    const target = branches.find((item) => item.id === id && item.brain_id === brainId);
    if (!target) throw new Error("Branch not found.");
    await idb.renameLocalBrainBranch(id, brainId, cleanName, ownerId);
    const updated = { ...target, name: cleanName };
    setBranches((previous) => previous.map((item) => item.id === id ? updated : item));
    if (target.name === activeBranch) setActiveBranch(cleanName);
  }, [brainId, activeBranch, branches, ownerId]);

  const setDefaultBranch = useCallback(async (name: string) => {
    if (!ownerId) throw new Error("A verified local owner is required.");
    await idb.setLocalBrainDefaultBranch(brainId, name, ownerId);
    setBranches((previous) => previous.map((item) => ({
      ...item,
      isMain: item.brain_id === brainId && item.name === name,
    })));
  }, [brainId, ownerId]);

  const createTag = useCallback(async (branchId: string, tag: string) => {
    const trimmed = tag.trim();
    if (!trimmed) return;
    const brain = await idb.getStrict<Brain>("brains", brainId);
    const target = await idb.getStrict<Branch>("branches", branchId);
    if (!brain || brain.localOwnerId !== ownerId || !target || target.brain_id !== brainId) {
      throw new Error("Branch ownership could not be verified.");
    }
    const existing = target.tags ?? [];
    if (existing.includes(trimmed)) return;
    const updated = { ...target, tags: [...existing, trimmed] };
    await idb.putStrict("branches", updated);
    setBranches((previous) => previous.map((item) => item.id === branchId ? updated : item));
  }, [brainId, ownerId]);

  /**
   * Read-only merge preview (accurate counts before any write). The owner
   * review step shows this before merging (E5-grade confirm for merges).
   */
  const previewBranchMerge = useCallback(async (branchId: string, strategy: MergeStrategy = "merge-commits"): Promise<MergePlan> => {
    const target = branches.find((item) => item.id === branchId && item.brain_id === brainId);
    if (!target || target.isMain) throw new Error("Choose a non-default branch to merge.");
    const main = branches.find((item) => item.isMain);
    if (!main) throw new Error("This Brain has no default branch to merge into.");
    const mainSnap = await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brainId, main.id, ownerId);
    const branchSnap = await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brainId, branchId, ownerId);
    return computeMergePlan(mainSnap.nodes, branchSnap.nodes, strategy);
  }, [brainId, ownerId, branches]);

  /**
   * Merge a local branch into the default branch (snapshot semantics — see
   * lib/branch-merge.ts). Ordering is data-safe: the atomic content save
   * happens first and the branch is deleted LAST, so any failure leaves the
   * branch intact and the merge retryable. merge-commits/squash record a
   * merged PullRequest; rebase lands the same combined content without a
   * merge record (the linear outcome).
   */
  const mergeBranch = useCallback(async (branchId: string, strategy: MergeStrategy): Promise<MergePlan> => {
    const target = branches.find((item) => item.id === branchId && item.brain_id === brainId);
    if (!target || target.isMain) throw new Error("Choose a non-default branch to merge.");
    const main = branches.find((item) => item.isMain);
    if (!main) throw new Error("This Brain has no default branch to merge into.");
    const mainSnap = await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brainId, main.id, ownerId);
    const branchSnap = await idb.readLocalBrainBranchSnapshot<Brain, Branch, Node>(brainId, branchId, ownerId);
    if (branchSnap.nodes.length === 0) {
      // An empty branch has nothing to contribute under any strategy: a squash
      // would silently replace main with nothing, and a combined merge would
      // record a no-op PR (deep-debug 2026-12-18).
      throw new Error("This branch has no nodes to merge.");
    }
    const plan = computeMergePlan(mainSnap.nodes, branchSnap.nodes, strategy);
    const rootNodeId = strategy === "squash" ? branchSnap.rootNodeId : mainSnap.rootNodeId;
    const mergedBrain: Brain = { ...mainSnap.brain, root_node_id: rootNodeId };
    await idb.saveBrainWithNodes(mergedBrain, plan.nodes, ownerId);
    if (strategy !== "rebase") {
      const record: PullRequest = {
        // Deterministic id: a retry after a partial merge (content landed but
        // the branch delete failed) replaces the same record instead of
        // duplicating the PR.
        id: `merge-pr-${branchId}`,
        brain_id: brainId,
        title: strategy === "squash" ? `Squash-merge ${target.name}` : `Merge ${target.name} into ${main.name}`,
        description: `${plan.updated} node(s) updated, ${plan.added} added, ${plan.kept} main-only node(s) ${strategy === "squash" ? "dropped" : "kept"}.`,
        source_branch: target.name,
        target_branch: main.name,
        status: "merged",
        created_at: Date.now(),
        merged_at: Date.now(),
      };
      await idb.putStrict("pull_requests", record);
      setPullRequests((previous) => [...previous.filter((item) => item.id !== record.id), record]);
    }
    // The branch is deleted LAST (data-safe: any earlier failure leaves it
    // intact and the merge retryable). The branch store refuses to delete the
    // ACTIVE branch, so when the merge target is the branch we are standing
    // on, switch to the default branch first — otherwise the merge lands its
    // content and PR and then fails the delete, surfacing a false
    // "merge failed" toast (deep-debug 2026-12-18).
    const targetIsActive = target.name === activeBranch;
    if (targetIsActive) {
      setActiveBranch(main.name);
      setActiveBranchId(main.id);
    }
    await idb.deleteLocalBrainBranch(branchId, brainId, targetIsActive ? main.name : activeBranch, ownerId);
    setBranches((previous) => previous.filter((item) => item.id !== branchId));
    return plan;
  }, [brainId, ownerId, branches, activeBranch]);

  return {
    branches, versions, pullRequests, activeBranch, activeBranchId, loadError, isLocalBrain,
    createBranch, switchBranch, deleteBranch, renameBranch, setDefaultBranch, createTag,
    previewBranchMerge, mergeBranch,
  };
}
