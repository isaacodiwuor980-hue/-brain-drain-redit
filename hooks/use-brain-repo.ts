import { useState, useEffect, useCallback } from "react";
import type { Brain, BrainVersion, Branch, PullRequest } from "@/lib/types";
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
        if (!brain || brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          // A Brain without a locally owned record is read-only here. The
          // drawer's API loader decides whether the requested cloud Brain is
          // actually visible; this hook must not block that valid read path.
          if (!cancelled) {
            setBranches([]);
            setPullRequests([]);
            setActiveBranchId("");
            setLoadError(null);
            setIsLocalBrain(false);
          }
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

  return {
    branches, versions, pullRequests, activeBranch, activeBranchId, loadError, isLocalBrain,
    createBranch, switchBranch, deleteBranch, renameBranch, setDefaultBranch, createTag,
  };
}
