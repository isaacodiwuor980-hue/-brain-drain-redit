import { useEffect, useState } from "react";
import { getBrain, listBrains, type BrainDetailResponse, type CloudBrain } from "@/lib/api/brains";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/auth/AuthContext";
import {
  brainCollaborationApi,
  type BrainCollaborativeSnapshot,
  type BrainCollaborationBranch,
  type BrainChangeRequest,
  type BrainChangeRequestDetail,
  type SharedBrainSummary,
  type CollaboratorBrainDetail,
} from "@/lib/api/community";

const PAGE_SIZE = 30;
type Result<T> = { key: string; value: T | null };
type EditableCollaboratorNode = {
  id: string;
  brain_id: string;
  node_type: "question" | "outcome";
  question_text?: string | null;
  result_text?: string | null;
  next_steps?: string | null;
  if_true_node_id: string | null;
  if_false_node_id: string | null;
  position?: Record<string, unknown>;
};
type ContributorWorkspace = {
  brainId: string;
  branch: BrainCollaborationBranch;
  headCommitId: string;
  baseCommitId: string;
  committedSnapshotJson: string;
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

function serializeContributionSnapshot(
  brainId: string,
  brain: BrainCollaborativeSnapshot["brain"],
  nodes: EditableCollaboratorNode[],
): BrainCollaborativeSnapshot {
  return {
    brain: {
      id: brainId,
      title: brain.title,
      category: brain.category,
      description: brain.description,
      root_node_id: brain.root_node_id ?? null,
    },
    nodes: nodes.map((node) => ({
      id: node.id,
      brain_id: brainId,
      node_type: node.node_type,
      question_text: node.question_text ?? "",
      result_text: node.result_text ?? "",
      next_steps: node.next_steps ?? "",
      ...(node.if_true_node_id ? { if_true_node_id: node.if_true_node_id } : {}),
      ...(node.if_false_node_id ? { if_false_node_id: node.if_false_node_id } : {}),
      ...(node.position ? { position: node.position } : {}),
    })),
  };
}

/** Public and explicitly shared Brain views; private local caches are never read here. */
export function PublicBrainLibrary() {
  const [page, setPage] = useState(0);
  const [list, setList] = useState<Result<{items: CloudBrain[]; hasMore: boolean}> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Result<BrainDetailResponse> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [network, setNetwork] = useState(() => ({ online: typeof navigator === "undefined" || navigator.onLine !== false, generation: 0 }));
  const { user } = useAuth();
  const [sharedItems, setSharedItems] = useState<Result<SharedBrainSummary[]> | null>(null);
  const [selectedSharedId, setSelectedSharedId] = useState<string | null>(null);
  const [sharedDetail, setSharedDetail] = useState<Result<CollaboratorBrainDetail> | null>(null);
  const [sharedRefresh, setSharedRefresh] = useState(0);

  const [branchName, setBranchName] = useState("expert/contribution");
  const [workspace, setWorkspace] = useState<ContributorWorkspace | null>(null);
  const [availableBranches, setAvailableBranches] = useState<{ brainId: string; items: BrainCollaborationBranch[] } | null>(null);
  const [branchListError, setBranchListError] = useState<{ brainId: string; message: string } | null>(null);
  const [sharedChangeRequests, setSharedChangeRequests] = useState<Result<BrainChangeRequest[]> | null>(null);
  const [selectedChangeRequestId, setSelectedChangeRequestId] = useState<string | null>(null);
  const [selectedChangeRequest, setSelectedChangeRequest] = useState<Result<BrainChangeRequestDetail> | null>(null);
  const [reviewCommentBody, setReviewCommentBody] = useState("");
  const [reviewCommentNodeId, setReviewCommentNodeId] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [draftBrain, setDraftBrain] = useState<BrainCollaborativeSnapshot["brain"] | null>(null);
  const [draftNodes, setDraftNodes] = useState<EditableCollaboratorNode[]>([]);
  const [commitMessage, setCommitMessage] = useState("Improve Brain reasoning");
  const [proposalTitle, setProposalTitle] = useState("Proposed Brain improvement");
  const [proposalDescription, setProposalDescription] = useState("");
  const [collaborationBusy, setCollaborationBusy] = useState(false);
  const [collaborationError, setCollaborationError] = useState<string | null>(null);
  const [proposalNotice, setProposalNotice] = useState<string | null>(null);

  const listKey = `${page}:${refresh}:${network.generation}`;
  const detailKey = `${selected}:${network.generation}`;
  const visibleList = list?.key === listKey ? list.value : undefined;
  const visibleDetail = detail?.key === detailKey ? detail.value : undefined;

  const sharedKey = `${user?.uid ?? user?.id ?? "guest"}:${sharedRefresh}:${network.generation}`;
  const visibleSharedItems = sharedItems?.key === sharedKey ? sharedItems.value : undefined;
  const sharedDetailKey = `${user?.uid ?? user?.id ?? "guest"}:${selectedSharedId}:${network.generation}`;
  const visibleSharedDetail = sharedDetail?.key === sharedDetailKey ? sharedDetail.value : undefined;
  const canInspectSharedBranches = ["contribute", "review"].includes(visibleSharedDetail?.access.permission ?? "");
  const visibleAvailableBranches = canInspectSharedBranches && availableBranches?.brainId === selectedSharedId
    ? availableBranches.items
    : [];
  const visibleBranchListError = canInspectSharedBranches && branchListError?.brainId === selectedSharedId
    ? branchListError.message
    : null;
  const sharedRequestsKey = `${selectedSharedId}:${visibleSharedDetail?.access.permission ?? "none"}:${sharedRefresh}:${network.generation}`;
  const visibleSharedRequests = sharedChangeRequests?.key === sharedRequestsKey ? sharedChangeRequests.value : undefined;
  const selectedChangeRequestKey = `${selectedSharedId}:${selectedChangeRequestId}:${network.generation}`;
  const visibleSelectedChangeRequest = selectedChangeRequest?.key === selectedChangeRequestKey ? selectedChangeRequest.value : undefined;

  const workingSnapshot: BrainCollaborativeSnapshot | null =
    selectedSharedId && draftBrain
      ? serializeContributionSnapshot(selectedSharedId, draftBrain, draftNodes)
      : null;
  const activeContributorProposal = workspace && Array.isArray(visibleSharedRequests)
    ? visibleSharedRequests.find((request) =>
        request.sourceBranchId === workspace.branch.id &&
        request.createdBy === (user?.uid ?? user?.id) &&
        ["open", "changes_requested", "conflicted"].includes(request.status)
      )
    : undefined;
  const hasUncommittedChanges = Boolean(workspace && stableJson(workingSnapshot) !== workspace.committedSnapshotJson);
  const hasContributionCommit = Boolean(workspace && workspace.headCommitId !== workspace.baseCommitId);

  useEffect(() => {
    const online = () => setNetwork(n => ({online:true,generation:n.generation+1}));
    const offline = () => setNetwork(n => ({online:false,generation:n.generation+1}));
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => { window.removeEventListener("online", online); window.removeEventListener("offline", offline); };
  }, []);

  useEffect(() => {
    if (!network.online || !user) return;
    let active = true;
    void brainCollaborationApi.listShared()
      .then(result => {
        if (!active) return;
        if (!Array.isArray(result.brains) || result.source !== "supabase") throw new Error("Unverified shared Brain list");
        setSharedItems({ key: sharedKey, value: result.brains });
      })
      .catch(() => { if (active) setSharedItems({ key: sharedKey, value: null }); });
    return () => { active = false; };
  }, [sharedKey, network.online, user]);

  useEffect(() => {
    if (!selectedSharedId || !network.online || !user) return;
    let active = true;
    void brainCollaborationApi.getSharedBrain(selectedSharedId)
      .then(result => {
        if (!active) return;
        if (!result?.brain || result.brain.id !== selectedSharedId || !Array.isArray(result.nodes) || result.source !== "supabase") {
          throw new Error("Unverified shared Brain detail");
        }
        setSharedDetail({ key: sharedDetailKey, value: result });
      })
      .catch(() => { if (active) setSharedDetail({ key: sharedDetailKey, value: null }); });
    return () => { active = false; };
  }, [selectedSharedId, sharedDetailKey, network.online, user]);

  useEffect(() => {
    if (!network.online) return;
    const controller = new AbortController();
    let active = true;
    void listBrains({ mine: false, limit: PAGE_SIZE, offset: page * PAGE_SIZE, signal: controller.signal })
      .then(result => {
        if (!active) return;
        if (result.source === "degraded" || !Array.isArray(result.brains) ||
            result.brains.some(brain => brain.isPublic !== true) || typeof result.hasMore !== "boolean") throw new Error("Unverified public library");
        setList({key:listKey,value:{items:result.brains,hasMore:result.hasMore}});
      }).catch(() => { if (active) setList({key:listKey,value:null}); });
    return () => { active = false; controller.abort(); };
  }, [page, listKey, network.online]);

  useEffect(() => {
    const permission = visibleSharedDetail?.access.permission;
    if (!selectedSharedId || !network.online || !permission || !["contribute", "review"].includes(permission)) return;
    let active = true;
    void brainCollaborationApi.listBranches(selectedSharedId)
      .then(result => {
        if (!active) return;
        setAvailableBranches({ brainId: selectedSharedId, items: result.branches });
        setBranchListError(null);
      })
      .catch(error => {
        if (!active) return;
        setBranchListError({
          brainId: selectedSharedId,
          message: error instanceof Error ? error.message : "Contributor branches are unavailable.",
        });
      });
    return () => { active = false; };
  }, [selectedSharedId, visibleSharedDetail?.access.permission, network.online, sharedRefresh]);

  useEffect(() => {
    const permission = visibleSharedDetail?.access.permission;
    if (!selectedSharedId || !network.online || !permission || !["comment", "contribute", "review"].includes(permission)) return;
    let active = true;
    void brainCollaborationApi.listChangeRequests(selectedSharedId)
      .then(result => {
        if (!active) return;
        setSharedChangeRequests({ key: sharedRequestsKey, value: result.changeRequests });
      })
      .catch(() => {
        if (!active) return;
        setSharedChangeRequests({ key: sharedRequestsKey, value: null });
      });
    return () => { active = false; };
  }, [selectedSharedId, visibleSharedDetail?.access.permission, sharedRequestsKey, network.online]);

  useEffect(() => {
    if (!selectedSharedId || !selectedChangeRequestId || !network.online || !user) return;
    let active = true;
    void brainCollaborationApi.getChangeRequest(selectedChangeRequestId)
      .then(result => {
        if (!active) return;
        if (result.request.id !== selectedChangeRequestId || !result.proposedSnapshot?.brain || !Array.isArray(result.proposedSnapshot.nodes)) {
          throw new Error("Unverified Brain change request detail");
        }
        setSelectedChangeRequest({ key: selectedChangeRequestKey, value: result });
      })
      .catch(() => {
        if (active) setSelectedChangeRequest({ key: selectedChangeRequestKey, value: null });
      });
    return () => { active = false; };
  }, [selectedSharedId, selectedChangeRequestId, selectedChangeRequestKey, network.online, user]);

  useEffect(() => {
    if (!selected || !network.online) return;
    const controller = new AbortController();
    let active = true;
    void getBrain(selected, controller.signal).then(result => {
      if (!active) return;
      if (!result?.brain || result.brain.id !== selected || result.brain.isPublic !== true || !Array.isArray(result.nodes)) throw new Error("Unverified public brain");
      setDetail({key:detailKey,value:result});
    }).catch(() => { if (active) setDetail({key:detailKey,value:null}); });
    return () => { active = false; controller.abort(); };
  }, [selected, detailKey, network.online]);

  const closeSharedBrain = () => {
    setSelectedSharedId(null);
    setSharedDetail(null);
    setWorkspace(null);
    setDraftBrain(null);
    setDraftNodes([]);
    setCollaborationError(null);
    setProposalNotice(null);
    setSelectedChangeRequestId(null);
    setSelectedChangeRequest(null);
    setReviewCommentBody("");
    setReviewCommentNodeId("");
    setReviewError(null);
  };

  const openContributorBranch = async (brainId: string, branchId: string) => {
    const loaded = await brainCollaborationApi.readBranch(brainId, branchId);
    if (
      loaded.branch.id !== branchId ||
      loaded.commit.id !== loaded.branch.headCommitId ||
      loaded.branch.state !== "active" ||
      loaded.commit.snapshot.brain.id !== brainId ||
      !Array.isArray(loaded.commit.snapshot.nodes)
    ) {
      throw new Error("The server returned an inconsistent contributor branch.");
    }
    const snapshot = loaded.commit.snapshot;
    const nodes = snapshot.nodes.map((raw) => {
      const node = raw as Record<string, unknown>;
      return {
        id: String(node.id),
        brain_id: brainId,
        node_type: node.node_type === "outcome" ? "outcome" as const : "question" as const,
        question_text: typeof node.question_text === "string" ? node.question_text : "",
        result_text: typeof node.result_text === "string" ? node.result_text : "",
        next_steps: typeof node.next_steps === "string" ? node.next_steps : "",
        if_true_node_id: typeof node.if_true_node_id === "string" ? node.if_true_node_id : null,
        if_false_node_id: typeof node.if_false_node_id === "string" ? node.if_false_node_id : null,
        ...(node.position && typeof node.position === "object" ? { position: node.position as Record<string, unknown> } : {}),
      };
    });
    setWorkspace({
      brainId,
      branch: loaded.branch,
      headCommitId: loaded.commit.id,
      baseCommitId: loaded.branch.baseCommitId ?? loaded.commit.id,
      committedSnapshotJson: stableJson(serializeContributionSnapshot(brainId, snapshot.brain, nodes)),
    });
    setDraftBrain(snapshot.brain);
    setDraftNodes(nodes);
  };

  const resumeContribution = async (branchId: string) => {
    if (!selectedSharedId || collaborationBusy || !network.online) return;
    setCollaborationBusy(true);
    setCollaborationError(null);
    setProposalNotice(null);
    try {
      await openContributorBranch(selectedSharedId, branchId);
      setProposalNotice("Your saved isolated branch has been reopened. The owner's main Brain is unchanged.");
    } catch (error) {
      setCollaborationError(error instanceof Error ? error.message : "The contributor branch could not be reopened.");
    } finally {
      setCollaborationBusy(false);
    }
  };

  const startContribution = async (item: CollaboratorBrainDetail) => {
    if (!selectedSharedId || item.access.permission !== "contribute" || !network.online || collaborationBusy) return;
    setCollaborationBusy(true);
    setCollaborationError(null);
    setProposalNotice(null);
    try {
      const suggestedName = branchName.trim() || `expert/contribution-${crypto.randomUUID().slice(0, 8)}`;
      const created = await brainCollaborationApi.createBranch(selectedSharedId, suggestedName, crypto.randomUUID());
      await openContributorBranch(selectedSharedId, created.branchId);
      const refreshed = await brainCollaborationApi.listBranches(selectedSharedId);
      setAvailableBranches({ brainId: selectedSharedId, items: refreshed.branches });
      setProposalNotice("An isolated contributor branch has been created. Your edits will not change the owner's main Brain.");
    } catch (error) {
      setCollaborationError(error instanceof Error ? error.message : "The contributor branch could not be opened.");
    } finally {
      setCollaborationBusy(false);
    }
  };

  const updateNode = (nodeId: string, patch: Partial<EditableCollaboratorNode>) => {
    setDraftNodes((current) => current.map((node) => node.id === nodeId ? { ...node, ...patch } : node));
  };

  const addNode = (nodeType: "question" | "outcome") => {
    if (!selectedSharedId) return;
    const id = crypto.randomUUID();
    const position = { x: 80, y: 100 + draftNodes.length * 120 };
    const node: EditableCollaboratorNode = {
      id,
      brain_id: selectedSharedId,
      node_type: nodeType,
      question_text: nodeType === "question" ? "New question or problem" : "",
      result_text: nodeType === "outcome" ? "New outcome or solution" : "",
      next_steps: "",
      if_true_node_id: null,
      if_false_node_id: null,
      position,
    };
    setDraftNodes((current) => [...current, node]);
    if (!draftBrain?.root_node_id && nodeType === "question") {
      setDraftBrain((current) => current ? { ...current, root_node_id: id } : current);
    }
  };

  const removeNode = (nodeId: string) => {
    setDraftNodes((current) => current
      .filter((node) => node.id !== nodeId)
      .map((node) => ({
        ...node,
        if_true_node_id: node.if_true_node_id === nodeId ? null : node.if_true_node_id,
        if_false_node_id: node.if_false_node_id === nodeId ? null : node.if_false_node_id,
      })));
    setDraftBrain((current) => current?.root_node_id === nodeId
      ? { ...current, root_node_id: draftNodes.find((node) => node.id !== nodeId && node.node_type === "question")?.id ?? null }
      : current);
  };

  const openReviewRequest = async (changeRequestId: string) => {
    if (!network.online || reviewBusy) return;
    setSelectedChangeRequest(null);
    setSelectedChangeRequestId(changeRequestId);
    setReviewError(null);
    try {
      const result = await brainCollaborationApi.getChangeRequest(changeRequestId);
      if (result.request.id !== changeRequestId || !Array.isArray(result.proposedSnapshot.nodes)) {
        throw new Error("The server returned an invalid proposal.");
      }
      const key = `${selectedSharedId}:${changeRequestId}:${network.generation}`;
      setSelectedChangeRequest({ key, value: result });
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : "The proposal could not be loaded.");
    }
  };

  const submitReviewComment = async () => {
    if (!selectedChangeRequestId || !reviewCommentBody.trim() || reviewBusy || !network.online) return;
    setReviewBusy(true);
    setReviewError(null);
    try {
      await brainCollaborationApi.addReviewComment(selectedChangeRequestId, {
        ...(reviewCommentNodeId ? { nodeId: reviewCommentNodeId } : {}),
        body: reviewCommentBody.trim(),
        operationId: crypto.randomUUID(),
      });
      const refreshed = await brainCollaborationApi.getChangeRequest(selectedChangeRequestId);
      const key = `${selectedSharedId}:${selectedChangeRequestId}:${network.generation}`;
      setSelectedChangeRequest({ key, value: refreshed });
      setReviewCommentBody("");
      setProposalNotice("Your contextual feedback was saved for the Brain owner and contributor.");
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : "Your feedback could not be saved.");
    } finally {
      setReviewBusy(false);
    }
  };

  const saveContributionCommit = async () => {
    if (!workspace || !workingSnapshot || collaborationBusy || !hasUncommittedChanges || !network.online) return;
    setCollaborationBusy(true);
    setCollaborationError(null);
    setProposalNotice(null);
    try {
      const result = await brainCollaborationApi.appendCommit(workspace.brainId, workspace.branch.id, {
        expectedHeadCommitId: workspace.headCommitId,
        message: commitMessage.trim() || "Improve Brain structure and reasoning",
        snapshot: workingSnapshot,
        operationId: crypto.randomUUID(),
      });
      if (result.status === "conflict") {
        throw new Error("This contributor branch changed in another session. Reload the branch and re-apply your edits before saving.");
      }
      const saved = await brainCollaborationApi.readBranch(workspace.brainId, workspace.branch.id);
      if (saved.commit.id !== result.commitId || saved.branch.headCommitId !== result.commitId) {
        throw new Error("The server did not confirm the new commit as the branch head.");
      }
      setWorkspace((current) => current ? {
        ...current,
        branch: saved.branch,
        headCommitId: saved.commit.id,
        committedSnapshotJson: stableJson(workingSnapshot),
      } : current);
      setProposalNotice("Your contribution is committed on its isolated branch. It is not part of the main Brain.");
    } catch (error) {
      setCollaborationError(error instanceof Error ? error.message : "The contribution could not be committed.");
    } finally {
      setCollaborationBusy(false);
    }
  };

  const submitContributionProposal = async () => {
    if (!workspace || !workingSnapshot || collaborationBusy || hasUncommittedChanges || !hasContributionCommit || !network.online) return;
    if (!Array.isArray(visibleSharedRequests)) {
      setCollaborationError("The existing proposal list could not be verified. Refresh it before opening or resubmitting to avoid creating a duplicate request.");
      return;
    }
    setCollaborationBusy(true);
    setCollaborationError(null);
    setProposalNotice(null);
    try {
      const title = proposalTitle.trim() || "Proposed Brain improvement";
      const description = proposalDescription.trim();
      if (activeContributorProposal?.status === "open") {
        setProposalNotice("Your proposal is already with the Brain owner. Add a comment to continue the discussion; do not open a duplicate request.");
        return;
      }
      if (activeContributorProposal?.status === "conflicted") {
        setCollaborationError("The owner's main Brain changed after your proposal. Start a fresh branch from the current main version before proposing again.");
        return;
      }
      if (activeContributorProposal?.status === "changes_requested") {
        if (workspace.headCommitId === activeContributorProposal.sourceCommitId) {
          setCollaborationError("The owner requested changes. Commit a new revision on this branch before resubmitting the existing proposal.");
          return;
        }
        const result = await brainCollaborationApi.resubmitChangeRequest(activeContributorProposal.id, {
          title,
          description,
          operationId: crypto.randomUUID(),
        });
        if (result.status === "conflicted") {
          setProposalNotice("The main Brain changed while you were revising. Your proposal is marked conflicted; no owner content was overwritten.");
        } else {
          setProposalNotice(`Revised proposal ${result.changeRequestId} resubmitted. The original discussion and request history are retained for the owner.`);
        }
      } else {
        const result = await brainCollaborationApi.openChangeRequest(workspace.brainId, {
          branchId: workspace.branch.id,
          title,
          description,
          operationId: crypto.randomUUID(),
        });
        setProposalNotice(`Proposal ${result.changeRequestId} submitted. The Brain owner can review the diff, request changes, reject it or merge it into main.`);
      }
      setSharedRefresh((value) => value + 1);
    } catch (error) {
      setCollaborationError(error instanceof Error ? error.message : "The proposal could not be submitted.");
    } finally {
      setCollaborationBusy(false);
    }
  };

  return <div className="container mx-auto p-6 space-y-6">
    <header className="space-y-2"><h1 className="text-2xl font-bold">Public brain library</h1>
      <p className="text-muted-foreground">Browse brains shared publicly. Your device-only and private brains are not shown here.</p></header>
    {user && <section aria-label="Brains shared with you" className="rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div><h2 className="font-semibold">Shared with me</h2><p className="text-sm text-muted-foreground">Private Brains an owner has explicitly shared with your account.</p></div>
        <Button size="sm" variant="outline" onClick={() => setSharedRefresh(value => value + 1)}>Refresh</Button>
      </div>
      {visibleSharedItems === undefined && <p role="status" className="text-sm text-muted-foreground">Loading shared Brains…</p>}
      {visibleSharedItems === null && <p role="status" className="text-sm text-muted-foreground">Shared Brain access is not available on this server yet. No private Brain has been exposed.</p>}
      {Array.isArray(visibleSharedItems) && visibleSharedItems.length === 0 && <p className="text-sm text-muted-foreground">No Brains have been shared with this account.</p>}
      {Array.isArray(visibleSharedItems) && visibleSharedItems.length > 0 && <ul className="grid gap-3 md:grid-cols-2">
        {visibleSharedItems.map(item => <li key={item.brain.id} className="rounded-lg border p-3 space-y-2">
          <h3 className="font-medium">{item.brain.title}</h3>
          <p className="text-sm text-muted-foreground line-clamp-2">{item.brain.description}</p>
          <p className="text-xs text-muted-foreground">Permission: {item.grant.permission}{item.grant.expiresAt ? ` · Expires ${new Date(item.grant.expiresAt).toLocaleDateString()}` : ""}</p>
          <Button size="sm" variant="outline" onClick={() => {
            setWorkspace(null);
            setDraftBrain(null);
            setDraftNodes([]);
            setCollaborationError(null);
            setProposalNotice(null);
            setSelectedChangeRequestId(null);
            setSelectedChangeRequest(null);
            setReviewCommentBody("");
            setReviewCommentNodeId("");
            setReviewError(null);
            setSharedDetail(null);
            setSelectedSharedId(item.brain.id);
          }}>Open shared Brain</Button>
        </li>)}
      </ul>}
      {selectedSharedId && <div className="border-t pt-3 space-y-3">
        <Button size="sm" variant="ghost" onClick={closeSharedBrain}>Close shared Brain</Button>
        {visibleSharedDetail === undefined && <p role="status" className="text-sm text-muted-foreground">Loading approved Brain content…</p>}
        {visibleSharedDetail === null && <p role="alert" className="text-sm text-muted-foreground">This access was revoked, expired or is no longer available.</p>}
        {visibleSharedDetail && <div className="space-y-3">
          <div><h3 className="text-lg font-semibold">{visibleSharedDetail.brain.title}</h3><p className="text-sm text-muted-foreground">{visibleSharedDetail.brain.description}</p><p className="text-xs text-muted-foreground">Shared by the owner · {visibleSharedDetail.access.permission} access</p></div>
          {!workspace && visibleSharedDetail.access.permission === "contribute" && visibleAvailableBranches.some((item) => !item.isMain && item.state === "active" && item.createdBy === (user?.uid ?? user?.id)) && (
            <div className="rounded-xl border p-4 space-y-2">
              <h4 className="font-semibold text-sm">Resume saved contribution</h4>
              {visibleAvailableBranches.filter((item) => !item.isMain && item.state === "active" && item.createdBy === (user?.uid ?? user?.id)).map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border p-2">
                  <div className="min-w-0"><p className="text-sm font-medium truncate">{item.name}</p><p className="text-xs text-muted-foreground">Head {item.headCommitId?.slice(0, 8) ?? "unavailable"}</p></div>
                  <Button size="sm" variant="outline" disabled={collaborationBusy} onClick={() => void resumeContribution(item.id)}>Resume</Button>
                </div>
              ))}
            </div>
          )}
          {visibleBranchListError && <p role="status" className="text-xs text-muted-foreground">{visibleBranchListError}</p>}
          {!workspace && ["comment", "contribute", "review"].includes(visibleSharedDetail.access.permission) && (
            <section aria-label="Brain proposal review" className="rounded-xl border p-4 space-y-3">
              <div>
                <h4 className="font-semibold">Ideas, proposals and expert feedback</h4>
                <p className="text-sm text-muted-foreground">Inspect submitted improvements, compare the proposed Brain with its saved context, and leave focused comments. Only the owner can approve or merge into main.</p>
              </div>
              {visibleSharedRequests === undefined && <p role="status" className="text-xs text-muted-foreground">Loading proposals…</p>}
              {visibleSharedRequests === null && <p role="status" className="text-xs text-muted-foreground">Proposal review is unavailable right now.</p>}
              {Array.isArray(visibleSharedRequests) && visibleSharedRequests.length === 0 && <p className="text-sm text-muted-foreground">No proposals have been submitted for this Brain yet.</p>}
              {Array.isArray(visibleSharedRequests) && visibleSharedRequests.length > 0 && (
                <div className="space-y-2">
                  {visibleSharedRequests.map((request) => (
                    <button
                      key={request.id}
                      type="button"
                      onClick={() => void openReviewRequest(request.id)}
                      className={`w-full rounded-lg border p-3 text-left space-y-1 hover:bg-muted/30 ${selectedChangeRequestId === request.id ? "border-primary bg-primary/5" : ""}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-medium text-sm">{request.title}</span>
                        <span className="text-[11px] uppercase text-muted-foreground">{request.status}</span>
                      </span>
                      <span className="block text-xs text-muted-foreground line-clamp-2">{request.description}</span>
                    </button>
                  ))}
                </div>
              )}
              {selectedChangeRequestId && visibleSelectedChangeRequest === undefined && <p role="status" className="text-xs text-muted-foreground">Loading proposal details…</p>}
              {selectedChangeRequestId && visibleSelectedChangeRequest === null && <p role="alert" className="text-xs text-muted-foreground">This proposal is unavailable or your access has changed.</p>}
              {visibleSelectedChangeRequest && (
                <div className="space-y-3 border-t pt-3">
                  <div>
                    <h5 className="font-medium">{visibleSelectedChangeRequest.request.title}</h5>
                    <p className="text-sm text-muted-foreground">{visibleSelectedChangeRequest.request.description}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Status: {visibleSelectedChangeRequest.request.status} · Submitted {new Date(visibleSelectedChangeRequest.request.createdAt).toLocaleString()}</p>
                  </div>
                  <div className="space-y-2">
                    <h6 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Proposed Brain content</h6>
                    {visibleSelectedChangeRequest.proposedSnapshot.nodes.map((raw, index) => {
                      const node = raw as Record<string, unknown>;
                      return (
                        <article key={String(node.id ?? index)} className="rounded-lg border p-2 space-y-1">
                          <p className="text-[11px] uppercase text-muted-foreground">{String(node.node_type ?? "node")}</p>
                          {typeof node.question_text === "string" && <p className="text-sm font-medium">{node.question_text}</p>}
                          {typeof node.result_text === "string" && <p className="text-sm">{node.result_text}</p>}
                          {typeof node.next_steps === "string" && <p className="text-xs text-muted-foreground">{node.next_steps}</p>}
                        </article>
                      );
                    })}
                  </div>
                  <div className="space-y-2">
                    <h6 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Discussion</h6>
                    {visibleSelectedChangeRequest.comments.map((comment) => (
                      <article key={comment.id} className="rounded-lg bg-muted/30 p-2 space-y-1">
                        <p className="text-sm">{comment.body}</p>
                        <p className="text-[11px] text-muted-foreground">{new Date(comment.createdAt).toLocaleString()}{comment.nodeId ? ` · node ${comment.nodeId}` : ""}</p>
                      </article>
                    ))}
                    {visibleSelectedChangeRequest.comments.length === 0 && <p className="text-xs text-muted-foreground">No discussion yet. Ask a question, point out a gap or offer an alternative.</p>}
                    <label className="block text-xs font-medium" htmlFor="shared-review-node">Attach feedback to a node (optional)</label>
                    <select id="shared-review-node" className="w-full rounded-md border bg-background p-2 text-sm" value={reviewCommentNodeId} onChange={(event) => setReviewCommentNodeId(event.target.value)}>
                      <option value="">General proposal feedback</option>
                      {visibleSelectedChangeRequest.proposedSnapshot.nodes.map((raw, index) => {
                        const node = raw as Record<string, unknown>;
                        const label = typeof node.question_text === "string" && node.question_text
                          ? node.question_text
                          : typeof node.result_text === "string" && node.result_text ? node.result_text : `Node ${index + 1}`;
                        return <option key={String(node.id ?? index)} value={String(node.id ?? "")}>{label}</option>;
                      })}
                    </select>
                    <Textarea rows={3} value={reviewCommentBody} onChange={(event) => setReviewCommentBody(event.target.value)} placeholder="Suggest missing evidence, a clearer path, an alternative or an unresolved question…" maxLength={10000} />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void submitReviewComment()}
                      disabled={
                        reviewBusy ||
                        !network.online ||
                        !reviewCommentBody.trim() ||
                        !["open", "changes_requested", "conflicted"].includes(visibleSelectedChangeRequest.request.status)
                      }
                    >
                      {reviewBusy ? "Saving feedback…" : "Send contextual feedback"}
                    </Button>
                    {!["open", "changes_requested", "conflicted"].includes(visibleSelectedChangeRequest.request.status) && (
                      <p className="text-xs text-muted-foreground">This proposal is closed to further comments.</p>
                    )}
                  </div>
                </div>
              )}
              {reviewError && <p role="alert" className="text-xs text-destructive">{reviewError}</p>}
            </section>
          )}
          {!workspace && visibleSharedDetail.access.permission === "contribute" && (
            <div className="rounded-xl border p-4 space-y-3">
              <div>
                <h4 className="font-semibold">Contribute on an isolated branch</h4>
                <p className="text-sm text-muted-foreground">Inspect the reasoning, suggest an alternative, identify missing evidence or improve the structure. Your work stays separate until the owner approves it.</p>
              </div>
              <Input value={branchName} onChange={(event) => setBranchName(event.target.value)} maxLength={80} placeholder="Branch name, e.g. expert/analysis" />
              <Button onClick={() => void startContribution(visibleSharedDetail)} disabled={collaborationBusy || !network.online || !branchName.trim()}>
                {collaborationBusy ? "Creating branch…" : "Start contribution"}
              </Button>
            </div>
          )}
          {!workspace && visibleSharedDetail.access.permission !== "contribute" && (
            <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
              This grant is read-only for this workspace. The Brain owner must grant Contribute access before you can create a branch and propose edits.
            </p>
          )}
          {workspace && draftBrain && (
            <div className="space-y-4 rounded-xl border p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="font-semibold">Branch: {workspace.branch.name}</h4>
                  <p className="text-xs text-muted-foreground">Isolated branch · head {workspace.headCommitId.slice(0, 8)} · main is unchanged</p>
                </div>
                <Button size="sm" variant="outline" disabled={collaborationBusy} onClick={() => {
                  setWorkspace(null);
                  setDraftBrain(null);
                  setDraftNodes([]);
                }}>Close editor</Button>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="contributor-brain-title">Brain title</label>
                <Input id="contributor-brain-title" value={draftBrain.title} onChange={(event) => setDraftBrain((current) => current ? { ...current, title: event.target.value } : current)} maxLength={300} />
                <label className="text-sm font-medium" htmlFor="contributor-brain-description">Description / context</label>
                <Textarea id="contributor-brain-description" rows={3} value={draftBrain.description} onChange={(event) => setDraftBrain((current) => current ? { ...current, description: event.target.value } : current)} maxLength={20000} />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => addNode("question")}>Add question</Button>
                <Button size="sm" variant="outline" onClick={() => addNode("outcome")}>Add outcome</Button>
                <label className="text-xs text-muted-foreground">Root node</label>
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" value={draftBrain.root_node_id ?? ""} onChange={(event) => setDraftBrain((current) => current ? { ...current, root_node_id: event.target.value || null } : current)}>
                  <option value="">No root selected</option>
                  {draftNodes.map((node) => <option key={node.id} value={node.id}>{node.node_type === "question" ? node.question_text || node.id : node.result_text || node.id}</option>)}
                </select>
              </div>

              <div className="space-y-3">
                {draftNodes.map((node, index) => (
                  <article key={node.id} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{node.node_type} {index + 1}</span>
                        {draftBrain.root_node_id === node.id && <span className="rounded bg-primary/10 px-2 py-0.5 text-[11px] text-primary">Root</span>}
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => removeNode(node.id)}>Remove</Button>
                    </div>
                    {node.node_type === "question" ? (
                      <Textarea rows={2} value={node.question_text ?? ""} onChange={(event) => updateNode(node.id, { question_text: event.target.value })} placeholder="Question, unresolved issue or decision to explore" maxLength={10000} />
                    ) : (
                      <Textarea rows={2} value={node.result_text ?? ""} onChange={(event) => updateNode(node.id, { result_text: event.target.value })} placeholder="Proposed outcome, solution or conclusion" maxLength={10000} />
                    )}
                    <Textarea rows={2} value={node.next_steps ?? ""} onChange={(event) => updateNode(node.id, { next_steps: event.target.value })} placeholder="Evidence, next steps or implementation notes" maxLength={10000} />
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="text-xs text-muted-foreground">If true / next link
                        <select className="mt-1 w-full rounded-md border bg-background p-2 text-sm" value={node.if_true_node_id ?? ""} onChange={(event) => updateNode(node.id, { if_true_node_id: event.target.value || null })}>
                          <option value="">No link</option>
                          {draftNodes.filter((item) => item.id !== node.id).map((item) => <option key={item.id} value={item.id}>{item.question_text || item.result_text || item.id}</option>)}
                        </select>
                      </label>
                      <label className="text-xs text-muted-foreground">If false / alternative link
                        <select className="mt-1 w-full rounded-md border bg-background p-2 text-sm" value={node.if_false_node_id ?? ""} onChange={(event) => updateNode(node.id, { if_false_node_id: event.target.value || null })}>
                          <option value="">No link</option>
                          {draftNodes.filter((item) => item.id !== node.id).map((item) => <option key={item.id} value={item.id}>{item.question_text || item.result_text || item.id}</option>)}
                        </select>
                      </label>
                    </div>
                  </article>
                ))}
                {draftNodes.length === 0 && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">This Brain has no nodes yet. Add a question or outcome to begin shaping the proposal.</p>}
              </div>

              <div className="border-t pt-4 space-y-3">
                <div className="grid gap-2">
                  <label className="text-sm font-medium" htmlFor="contribution-commit-message">Commit message</label>
                  <Input id="contribution-commit-message" value={commitMessage} onChange={(event) => setCommitMessage(event.target.value)} maxLength={500} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void saveContributionCommit()} disabled={collaborationBusy || !hasUncommittedChanges || !network.online}>
                    {collaborationBusy ? "Saving…" : "Save branch commit"}
                  </Button>
                  <span className="self-center text-xs text-muted-foreground">
                    {hasUncommittedChanges ? "Uncommitted edits" : "All edits committed"}
                  </span>
                </div>
                <div className="grid gap-2 border-t pt-3">
                  <label className="text-sm font-medium" htmlFor="contribution-proposal-title">Proposal title</label>
                  <Input id="contribution-proposal-title" value={proposalTitle} onChange={(event) => setProposalTitle(event.target.value)} maxLength={160} />
                  <label className="text-sm font-medium" htmlFor="contribution-proposal-description">What changed and why?</label>
                  <Textarea id="contribution-proposal-description" rows={3} value={proposalDescription} onChange={(event) => setProposalDescription(event.target.value)} maxLength={20000} placeholder="Describe the problem, reasoning, evidence, inspiration and unresolved questions." />
                  {activeContributorProposal && (
                    <p className="text-xs text-muted-foreground">
                      Existing proposal: {activeContributorProposal.status.replaceAll("_", " ")} · {activeContributorProposal.id.slice(0, 8)}
                    </p>
                  )}
                  {activeContributorProposal?.status === "open" ? (
                    <p role="status" className="rounded-lg border p-3 text-sm text-muted-foreground">This branch already has a proposal under review. Continue the discussion with contextual comments rather than opening a duplicate.</p>
                  ) : (
                    <Button variant="outline" onClick={() => void submitContributionProposal()} disabled={collaborationBusy || hasUncommittedChanges || !hasContributionCommit || !network.online || !Array.isArray(visibleSharedRequests) || (activeContributorProposal?.status === "changes_requested" && workspace.headCommitId === activeContributorProposal.sourceCommitId) || activeContributorProposal?.status === "conflicted"}>
                      {collaborationBusy ? "Submitting…" : activeContributorProposal?.status === "changes_requested" ? "Resubmit revised proposal" : "Submit proposal for owner review"}
                    </Button>
                  )}
                  {activeContributorProposal?.status === "changes_requested" && workspace.headCommitId === activeContributorProposal.sourceCommitId && <p className="text-xs text-muted-foreground">The owner requested changes. Commit a new revision before resubmitting the same proposal.</p>}
                  {activeContributorProposal?.status === "conflicted" && <p className="text-xs text-muted-foreground">The main Brain changed. Start a fresh branch from the latest main version.</p>}
                  {visibleSharedRequests === undefined && <p className="text-xs text-muted-foreground">Loading existing proposals before enabling submission…</p>}
                  {visibleSharedRequests === null && <p role="alert" className="text-xs text-destructive">Existing proposals could not be verified. Refresh the shared Brain before submitting.</p>}
                  {!hasContributionCommit && <p className="text-xs text-muted-foreground">Make and save at least one change before submitting a proposal.</p>}
                  {hasUncommittedChanges && <p className="text-xs text-muted-foreground">Save your current edits as a commit before opening or resubmitting the proposal.</p>}
                </div>
              </div>
            </div>
          )}
          {collaborationError && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{collaborationError}</p>}
          {proposalNotice && <p role="status" className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm">{proposalNotice}</p>}
          {!workspace && <div className="space-y-3">
            {visibleSharedDetail.nodes.map(node => <article key={node.id} className="rounded-lg border p-3 space-y-1">
              {node.question_text && <p className="font-medium">{node.question_text}</p>}
              {node.result_text && <p className="text-sm">{node.result_text}</p>}
              {node.next_steps && <p className="text-sm text-muted-foreground">{node.next_steps}</p>}
            </article>)}
          </div>}
          <p className="text-xs text-muted-foreground">Contributions are saved to an isolated server branch. Private attachments are excluded from the shared snapshot. The owner alone controls merges into the main Brain.</p>
        </div>}
      </div>}
    </section>}
    <p role="status" className="text-sm text-muted-foreground">Private and device-only library views remain paused; existing work is retained on this device.</p>
    {!network.online ? <p role="status">Connect to view public brains.</p> : <>
      {visibleList === undefined && <p role="status">Loading public brains…</p>}
      {visibleList === null && <div role="alert"><p>Public brains are unavailable right now.</p><Button variant="outline" onClick={() => setRefresh(n => n + 1)}>Try again</Button></div>}
      {visibleList && <>
        {visibleList.items.length === 0 ? <p>No public brains found on this page.</p> : <ul className="grid gap-3 md:grid-cols-2">
          {visibleList.items.map(brain => <li key={brain.id} className="rounded-xl border bg-card p-4 space-y-2">
            <h2 className="font-semibold">{brain.title}</h2><p className="text-sm text-muted-foreground">{brain.description}</p>
            <Button variant="outline" onClick={() => { setDetail(null); setSelected(brain.id); }}>View public brain</Button>
          </li>)}
        </ul>}
        <div className="flex gap-2"><Button variant="outline" disabled={page === 0} onClick={() => { setSelected(null); setPage(p => p - 1); }}>Previous</Button>
          <Button variant="outline" disabled={!visibleList.hasMore} onClick={() => { setSelected(null); setPage(p => p + 1); }}>Next</Button></div>
      </>}
      {selected && <section aria-label="Public brain details" className="rounded-xl border bg-card p-4 space-y-3">
        <Button variant="ghost" onClick={() => { setSelected(null); setDetail(null); }}>Close details</Button>
        {visibleDetail === undefined && <p role="status">Loading brain…</p>}
        {visibleDetail === null && <p role="alert">This brain is no longer available or could not be loaded.</p>}
        {visibleDetail && <><h2 className="text-xl font-semibold">{visibleDetail.brain.title}</h2>
          <p>{visibleDetail.brain.description}</p><ul className="space-y-2">{visibleDetail.nodes.map(node => <li key={node.id} className="rounded border p-3">
            {node.question_text && <p>{node.question_text}</p>}{node.result_text && <p>{node.result_text}</p>}{node.next_steps && <p>{node.next_steps}</p>}
          </li>)}</ul></>}
      </section>}
    </>}
  </div>;
}
