import { useState, useEffect, useRef } from "react";
import { Brain, Branch, Node } from "@/lib/types";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Network,
  Play,
  Link2,
  Activity,
  GitCommit,
  Target,
  MessageSquare,
  GitBranch,
  GitPullRequest,
  GitMerge,
  FileArchive,
  BrainCircuit,
  Star,
  ChevronDown,
  Tag as TagIcon,
  Download,
  MoreHorizontal,
  Settings,
} from "lucide-react";
import { idb } from "@/lib/db";
import { loadBrainData } from "@/lib/load-brain-data";
import { getBrainSyncState, saveBrainSnapshot } from "@/lib/api/brains";
import { isBrainCollaborationAvailable } from "@/lib/brain-collaboration-release";
import { getLocalBrainStatusLabel, getLocalBrainStatusChangeCopy } from "@/lib/brain-local-status";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import type { BrainDeletionResult } from "@/lib/delete-brain";
import { triggerHaptic } from "@/lib/device";
import { trackEvent } from "@/lib/analytics";
import { format } from "date-fns";
import { SHARE_URL_WARN_LENGTH } from "@/lib/share-link";
import { preparePortableBrainShare } from "@/lib/prepare-brain-share";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/auth/AuthContext";
import { canLinkLocalBrains, isOwnedLocalBrain } from "@/lib/brain-connections-access";
import { useBrainRepo } from "@/hooks/use-brain-repo";
import { BrainChatRuntime } from "./runtime/BrainChatRuntime";
import { BranchManagerSidebar } from "./BranchManagerSidebar";
import { NodeEditor } from "./NodeEditor";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { WikiPanel, IssuesPanel, DiscussionsPanel } from "./BrainWorkspacePanels";
import { BrainList, loadBrainLists, createBrainList, toggleBrainInList } from "@/lib/brain-lists";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { saveBrainGuarded, saveBrainGuardedBranch } from "@/lib/brain-freeze";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { SkillExtractModal, type ExtractMode } from "./SkillExtractModal";
import { Sparkles, Rocket, Users, UserPlus, ShieldCheck, RefreshCw } from "lucide-react";
import {
  brainCollaborationApi,
  expertsApi,
  type BrainAccessGrant,
  type BrainAccessPermission,
  type BrainChangeRequest,
  type BrainChangeRequestDetail,
  type ExpertPublic,
} from "@/lib/api/community";

function BrainCollaborationPanel({ brainId }: { brainId: string }) {
  const [experts, setExperts] = useState<ExpertPublic[]>([]);
  const [grants, setGrants] = useState<BrainAccessGrant[]>([]);
  const [selectedExpertId, setSelectedExpertId] = useState("");
  const [selectedPermission, setSelectedPermission] = useState<BrainAccessPermission>("view");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [grantServiceReady, setGrantServiceReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [changeRequests, setChangeRequests] = useState<BrainChangeRequest[]>([]);
  const [changeRequestServiceReady, setChangeRequestServiceReady] = useState(false);
  const brainCollaborationReady = isBrainCollaborationAvailable(
    grantServiceReady,
    changeRequestServiceReady,
    loading,
  );
  const [selectedChangeRequestId, setSelectedChangeRequestId] = useState("");
  const [selectedChangeRequest, setSelectedChangeRequest] =
    useState<BrainChangeRequestDetail | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewNodeId, setReviewNodeId] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const { toast } = useToast();
  const { user } = useAuth();
  const [cloudSaving, setCloudSaving] = useState(false);
  const [cloudSaveError, setCloudSaveError] = useState<string | null>(null);
  const [cloudSaveStatus, setCloudSaveStatus] = useState<string | null>(null);

  const saveOwnerBrainSnapshot = async () => {
    const ownerId = user?.uid ?? user?.id ?? null;
    if (!ownerId || ownerId.startsWith("guest-") || ownerId.startsWith("guest:")) {
      throw new Error("Sign in with a Supabase account before sharing this Brain.");
    }
    const token = await getVerifiedAuthToken(ownerId);
    const data = await loadBrainData(brainId, ownerId);
    if (!data || data.brain.id !== brainId || data.brain.localOwnerId !== ownerId) {
      throw new Error("Only a locally owned Brain can be shared from this device.");
    }
    const localBranches = await idb.getAllStrict<import("@/lib/types").Branch>("branches");
    const defaultBranch = localBranches.find(
      (item) => item.brain_id === brainId && item.isMain === true,
    );
    if (!defaultBranch) {
      throw new Error(
        "A verified default local branch is required before creating a cloud snapshot.",
      );
    }
    const mainSnapshot = await idb.readLocalBrainBranchSnapshot<
      Brain,
      import("@/lib/types").Branch,
      Node
    >(brainId, defaultBranch.id, ownerId);
    const uploadBrain: Brain = { ...mainSnapshot.brain, root_node_id: mainSnapshot.rootNodeId };
    const mainNodes = mainSnapshot.nodes;
    if (mainNodes.some((node) => (node.attachments?.length ?? 0) > 0)) {
      throw new Error(
        "This Brain contains private file attachments. Secure media sync is not enabled yet, so it cannot be uploaded or shared.",
      );
    }
    // Local branch IDs and fork lineage are private device metadata. The cloud
    // repository baseline contains only the selected owner-controlled main.
    const cloudNodes = mainNodes.map(
      ({ branch_id: _branchId, forked_from_node_id: _forkedFrom, ...node }) => node,
    );

    const state = await getBrainSyncState(brainId, token);
    const localRevision = uploadBrain.cloudRevision ?? 0;
    if (state.exists && localRevision !== state.revision) {
      throw new Error(
        "The cloud Brain has a different or newer revision than this device. Reload and compare the cloud version before sharing; no overwrite was attempted.",
      );
    }
    if (!state.exists && localRevision !== 0) {
      throw new Error(
        "This device has an old cloud revision marker but the server has no matching Brain. Resolve the sync state before sharing.",
      );
    }

    const result = await saveBrainSnapshot(
      brainId,
      {
        expectedRevision: state.revision,
        operationId: crypto.randomUUID(),
        brain: uploadBrain,
        nodes: cloudNodes,
      },
      token,
    );

    try {
      // The cloud write is confirmed. Update only the local CAS cursor; do
      // not rewrite nodes or metadata that may have changed while the request
      // was in flight. A concurrent cursor change is rejected instead.
      await idb.updateOwnedBrain<Brain>(brainId, ownerId, (current) => {
        if ((current.cloudRevision ?? 0) !== (uploadBrain.cloudRevision ?? 0)) {
          throw new Error(
            "The local cloud revision changed while saving. Reload before updating the marker.",
          );
        }
        return { ...current, cloudRevision: result.revision };
      });
    } catch {
      // The cloud operation is confirmed. If the local cursor cannot be
      // persisted, the next attempt will fail closed on the revision mismatch.
      toast({
        title: "Cloud snapshot saved",
        description: `Revision ${result.revision} is on the server, but this device could not store its revision marker. Reload before editing or sharing again.`,
        variant: "destructive",
      });
    }
    setCloudSaveStatus(
      `Cloud copy saved at revision ${result.revision}. Private attachments are not included.`,
    );
    setCloudSaveError(null);
    return result;
  };

  const handleCloudSave = async () => {
    if (!brainCollaborationReady) {
      setCloudSaveError(
        "Cloud snapshots and expert collaboration are disabled on this server. This Brain remains local; no cloud copy or access grant was created.",
      );
      return;
    }
    if (cloudSaving || saving) return;
    setCloudSaving(true);
    setCloudSaveError(null);
    try {
      const result = await saveOwnerBrainSnapshot();
      await brainCollaborationApi.initRepository(brainId, crypto.randomUUID());
      const mainSync = await brainCollaborationApi.syncMainSnapshot(brainId, crypto.randomUUID());
      await refresh();
      toast({
        title: "Brain saved to cloud",
        description:
          mainSync.conflictedRequests > 0
            ? `Version ${result.revision} is in the main repository. ${mainSync.conflictedRequests} older proposal(s) were marked conflicted because the owner Brain changed; no proposed work was merged or deleted.`
            : `Version ${result.revision} is now in the main repository. Private attachments were not uploaded.`,
      });
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : "The Brain could not be saved to cloud storage.";
      setCloudSaveError(message);
      toast({ title: "Cloud save blocked", description: message, variant: "destructive" });
    } finally {
      setCloudSaving(false);
    }
  };

  const refresh = async () => {
    setLoading(true);
    setError(null);
    setGrantError(null);
    setSelectedChangeRequest(null);
    const [directoryResult, grantsResult, requestsResult] = await Promise.allSettled([
      expertsApi.list(),
      brainCollaborationApi.listGrants(brainId),
      brainCollaborationApi.listChangeRequests(brainId),
    ]);
    if (directoryResult.status === "fulfilled") {
      const available = directoryResult.value.experts;
      setExperts(available);
      setSelectedExpertId((current) =>
        current && available.some((expert) => expert.id === current)
          ? current
          : (available[0]?.id ?? ""),
      );
    } else {
      setError(
        directoryResult.reason instanceof Error
          ? directoryResult.reason.message
          : "The verified expert directory is unavailable.",
      );
    }
    if (grantsResult.status === "fulfilled") {
      setGrants(grantsResult.value.grants);
      setGrantServiceReady(true);
    } else {
      setGrants([]);
      setGrantServiceReady(false);
      setGrantError(
        "Shared Brain access is not enabled on the connected server yet. No access has been granted.",
      );
    }
    if (requestsResult.status === "fulfilled") {
      setChangeRequests(requestsResult.value.changeRequests);
      setChangeRequestServiceReady(true);
    } else {
      setChangeRequests([]);
      setSelectedChangeRequest(null);
      setSelectedChangeRequestId("");
      setChangeRequestServiceReady(false);
    }
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      expertsApi.list(),
      brainCollaborationApi.listGrants(brainId),
      brainCollaborationApi.listChangeRequests(brainId),
    ]).then(([directoryResult, grantsResult, requestsResult]) => {
      if (cancelled) return;
      if (directoryResult.status === "fulfilled") {
        const available = directoryResult.value.experts;
        setExperts(available);
        setSelectedExpertId((current) =>
          current && available.some((expert) => expert.id === current)
            ? current
            : (available[0]?.id ?? ""),
        );
      } else {
        setError(
          directoryResult.reason instanceof Error
            ? directoryResult.reason.message
            : "The verified expert directory is unavailable.",
        );
      }
      if (grantsResult.status === "fulfilled") {
        setGrants(grantsResult.value.grants);
        setGrantServiceReady(true);
      } else {
        setGrants([]);
        setGrantServiceReady(false);
        setGrantError(
          "Shared Brain access is not enabled on the connected server yet. No access has been granted.",
        );
      }
      if (requestsResult.status === "fulfilled") {
        setChangeRequests(requestsResult.value.changeRequests);
        setChangeRequestServiceReady(true);
      } else {
        setChangeRequests([]);
        setSelectedChangeRequest(null);
        setSelectedChangeRequestId("");
        setChangeRequestServiceReady(false);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [brainId]);

  useEffect(() => {
    if (!selectedChangeRequestId || !brainCollaborationReady) return;
    let active = true;
    void brainCollaborationApi
      .getChangeRequest(selectedChangeRequestId)
      .then((detail) => {
        if (active) setSelectedChangeRequest(detail);
      })
      .catch(() => {
        if (active) setSelectedChangeRequest(null);
      });
    return () => {
      active = false;
    };
  }, [selectedChangeRequestId, brainCollaborationReady]);

  const handleReviewComment = async () => {
    if (!brainCollaborationReady || !selectedChangeRequestId || !reviewNote.trim() || reviewBusy)
      return;
    setReviewBusy(true);
    try {
      await brainCollaborationApi.addReviewComment(selectedChangeRequestId, {
        nodeId: reviewNodeId || undefined,
        body: reviewNote.trim(),
        operationId: crypto.randomUUID(),
      });
      setReviewNote("");
      setReviewNodeId("");
      const detail = await brainCollaborationApi.getChangeRequest(selectedChangeRequestId);
      setSelectedChangeRequest(detail);
      toast({
        title: "Review comment added",
        description: "The contributor can see this contextual feedback.",
      });
    } catch (reason) {
      toast({
        title: "Could not add review comment",
        description: reason instanceof Error ? reason.message : "The review comment was not saved.",
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const handleChangeRequestDecision = async (decision: "changes_requested" | "rejected") => {
    if (!brainCollaborationReady || !selectedChangeRequestId || reviewBusy) return;
    setReviewBusy(true);
    try {
      await brainCollaborationApi.reviewChangeRequest(
        selectedChangeRequestId,
        decision,
        crypto.randomUUID(),
      );
      await refresh();
      const detail = await brainCollaborationApi.getChangeRequest(selectedChangeRequestId);
      setSelectedChangeRequest(detail);
      toast({
        title: decision === "rejected" ? "Proposal rejected" : "Changes requested",
        description: "The review decision has been recorded.",
      });
    } catch (reason) {
      toast({
        title: "Review decision failed",
        description:
          reason instanceof Error ? reason.message : "The server did not save the decision.",
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const handleMergeChangeRequest = async () => {
    if (!brainCollaborationReady || !selectedChangeRequestId || reviewBusy) return;
    setReviewBusy(true);
    try {
      const result = await brainCollaborationApi.mergeChangeRequest(
        selectedChangeRequestId,
        crypto.randomUUID(),
      );
      if (result.status === "conflicted") {
        toast({
          title: "Main Brain changed",
          description:
            "This proposal is now marked conflicted. Refresh and resolve the differences before a new merge.",
          variant: "destructive",
        });
      } else {
        toast({
          title: "Proposal merged",
          description: "The approved snapshot is now the main Brain version.",
        });
      }
      await refresh();
      const detail = await brainCollaborationApi.getChangeRequest(selectedChangeRequestId);
      setSelectedChangeRequest(detail);
    } catch (reason) {
      toast({
        title: "Merge blocked",
        description: reason instanceof Error ? reason.message : "The merge was not completed.",
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const visibleSelectedChangeRequest =
    brainCollaborationReady && selectedChangeRequest?.request.id === selectedChangeRequestId
      ? selectedChangeRequest
      : null;

  const selectedDiff = (() => {
    const base = visibleSelectedChangeRequest?.baseSnapshot?.nodes ?? [];
    const proposed = visibleSelectedChangeRequest?.proposedSnapshot?.nodes ?? [];
    const baseMap = new Map<string, Record<string, unknown>>(
      base.map((node) => [String(node.id), node] as const),
    );
    const proposedMap = new Map<string, Record<string, unknown>>(
      proposed.map((node) => [String(node.id), node] as const),
    );
    const added = proposed.filter((node) => !baseMap.has(String(node.id)));
    const removed = base.filter((node) => !proposedMap.has(String(node.id)));
    const changed = proposed.flatMap((node) => {
      const previous = baseMap.get(String(node.id));
      if (!previous || JSON.stringify(previous) === JSON.stringify(node)) return [];
      return [{ id: String(node.id), before: previous, after: node }];
    });
    return { added, removed, changed };
  })();

  const handleGrant = async () => {
    if (!selectedExpertId || !brainCollaborationReady || saving || cloudSaving) return;
    setSaving(true);
    setCloudSaveError(null);
    try {
      // Never share a device-only or stale copy. Save a server-authorized,
      // CAS-protected owner snapshot first, then create the immutable main
      // repository baseline, then grant only the selected permission.
      const saved = await saveOwnerBrainSnapshot();
      await brainCollaborationApi.initRepository(brainId, crypto.randomUUID());
      const mainSync = await brainCollaborationApi.syncMainSnapshot(brainId, crypto.randomUUID());
      await brainCollaborationApi.grant(brainId, {
        expertId: selectedExpertId,
        permission: selectedPermission,
        operationId: crypto.randomUUID(),
      });
      await refresh();
      toast({
        title: "Expert access saved",
        description:
          mainSync.conflictedRequests > 0
            ? `Cloud revision ${saved.revision} was saved and ${mainSync.conflictedRequests} stale proposal(s) were marked conflicted. The expert has ${selectedPermission} access to this Brain only; your main Brain remains owner-controlled.`
            : `Cloud revision ${saved.revision} was saved. The expert has ${selectedPermission} access to this Brain only; your main Brain remains owner-controlled.`,
      });
    } catch (reason) {
      const message =
        reason instanceof Error
          ? reason.message
          : "The server did not confirm the Brain save and access change.";
      setCloudSaveError(message);
      toast({
        title: "Could not grant access",
        description: message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (grant: BrainAccessGrant) => {
    if (!grantServiceReady || loading || saving || grant.status !== "active") return;
    setSaving(true);
    try {
      await brainCollaborationApi.revoke(brainId, grant.id, crypto.randomUUID());
      await refresh();
      toast({
        title: "Expert access revoked",
        description: "Future server reads of this Brain will be denied to this expert.",
      });
    } catch (reason) {
      toast({
        title: "Could not revoke access",
        description:
          reason instanceof Error ? reason.message : "The server did not confirm revocation.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const selectedExpert = experts.find((expert) => expert.id === selectedExpertId);
  const grantedExpertIds = new Set(
    grants.filter((grant) => grant.status === "active").map((grant) => grant.expertId),
  );

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-2">
        <div className="flex items-center gap-2 font-semibold">
          <Users className="h-4 w-4 text-primary" />
          Work with an expert on this Brain
        </div>
        <p className="text-sm text-muted-foreground">
          Connect a verified expert to this selected Brain. The expert can inspect its reasoning and
          help identify gaps. Your private library and other Brains are not shared by this grant.
        </p>
        <p className="text-xs text-muted-foreground">
          View and comment access let an expert inspect and discuss this Brain. Contribute access
          lets them create an isolated server-backed branch and submit a change request. Only you
          can approve or merge changes into the main Brain.
        </p>
      </div>

      <div className="space-y-3 rounded-xl border p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h4 className="font-semibold text-sm">Owner-controlled cloud snapshot</h4>
            <p className="text-xs text-muted-foreground">
              {brainCollaborationReady
                ? "A verified, revision-checked copy is saved before an expert receives access. Inline attachments stay private and are not synced in this version."
                : "Cloud snapshots and expert access are paused on this server. This Brain stays local to this device; no cloud upload or access grant is made."}
            </p>
            {cloudSaveStatus && (
              <p role="status" className="mt-1 text-xs text-muted-foreground">
                {cloudSaveStatus}
              </p>
            )}
            {cloudSaveError && (
              <p role="alert" className="mt-1 text-xs text-destructive">
                {cloudSaveError}
              </p>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleCloudSave()}
            disabled={!brainCollaborationReady || cloudSaving || saving}
          >
            {cloudSaving
              ? "Saving…"
              : brainCollaborationReady
                ? "Save to cloud"
                : "Cloud save paused"}
          </Button>
        </div>
      </div>

      <div className="space-y-3 rounded-xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="font-semibold text-sm">Verified experts</h4>
            <p className="text-xs text-muted-foreground">
              Choose an expert profile to grant access to this Brain.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refresh()}
            disabled={loading || saving}
          >
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {experts.length === 0 && !loading ? (
          <p className="text-sm text-muted-foreground rounded-lg border border-dashed p-3">
            No public verified experts are available in the directory yet.
          </p>
        ) : (
          <div className="flex flex-col sm:flex-row gap-2">
            <Select value={selectedExpertId} onValueChange={setSelectedExpertId}>
              <SelectTrigger className="flex-1">
                <SelectValue placeholder="Choose a verified expert" />
              </SelectTrigger>
              <SelectContent>
                {experts.map((expert) => (
                  <SelectItem key={expert.id} value={expert.id}>
                    {expert.displayName} · {expert.expertise}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={selectedPermission}
              onValueChange={(value) => setSelectedPermission(value as BrainAccessPermission)}
            >
              <SelectTrigger className="sm:w-44">
                <SelectValue placeholder="Permission" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="view">View</SelectItem>
                <SelectItem value="comment">Comment</SelectItem>
                <SelectItem value="contribute">Contribute</SelectItem>
                <SelectItem value="review">Review</SelectItem>
              </SelectContent>
            </Select>
            <Button
              onClick={() => void handleGrant()}
              disabled={
                !brainCollaborationReady ||
                !selectedExpert ||
                saving ||
                cloudSaving ||
                grantedExpertIds.has(selectedExpertId)
              }
            >
              <UserPlus className="h-4 w-4 mr-2" />
              {saving ? "Saving & granting…" : `Save & grant ${selectedPermission}`}
            </Button>
          </div>
        )}
        {grantError && (
          <p role="status" className="text-xs text-muted-foreground rounded-lg bg-muted/40 p-3">
            {grantError}
          </p>
        )}
        {selectedExpert && grantedExpertIds.has(selectedExpert.id) && (
          <p className="text-xs text-muted-foreground">
            This expert already has an active grant for this Brain.
          </p>
        )}
      </div>

      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-primary" />
          <h4 className="font-semibold text-sm">People with access</h4>
        </div>
        {!grantServiceReady ? (
          <p className="text-sm text-muted-foreground border border-dashed rounded-lg p-3">
            The grant list is unavailable until the server-side collaboration migration and feature
            gate are deployed. The controls above remain disabled.
          </p>
        ) : grants.length === 0 ? (
          <p className="text-sm text-muted-foreground border border-dashed rounded-lg p-3">
            No experts have access to this Brain.
          </p>
        ) : (
          <div className="space-y-2">
            {grants.map((grant) => (
              <div
                key={grant.id}
                className="flex items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">
                    {grant.displayName || "Verified expert"}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">
                    {grant.expertise || "Expert"} · {grant.permission} · {grant.status}
                  </p>
                  {grant.expiresAt && (
                    <p className="text-[11px] text-muted-foreground">
                      Expires {new Date(grant.expiresAt).toLocaleDateString()}
                    </p>
                  )}
                </div>
                {grant.status === "active" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void handleRevoke(grant)}
                  >
                    Revoke
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3 rounded-xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="font-semibold text-sm">Proposed Brain improvements</h4>
            <p className="text-xs text-muted-foreground">
              Review contributor branches, compare snapshots and decide what enters main.
            </p>
          </div>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()}>
            Refresh proposals
          </Button>
        </div>
        {!changeRequestServiceReady ? (
          <p className="text-sm text-muted-foreground border border-dashed rounded-lg p-3">
            Change-request review is not available until the Git collaboration migration and server
            feature gate are deployed.
          </p>
        ) : changeRequests.length === 0 ? (
          <p className="text-sm text-muted-foreground border border-dashed rounded-lg p-3">
            No expert or community proposals have been submitted for this Brain.
          </p>
        ) : (
          <div className="space-y-2">
            {changeRequests.map((request) => (
              <div
                key={request.id}
                className="flex items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{request.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {request.sourceBranchName} · {request.status}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSelectedChangeRequest(null);
                    setSelectedChangeRequestId(request.id);
                  }}
                >
                  Review
                </Button>
              </div>
            ))}
          </div>
        )}
        {selectedChangeRequestId && visibleSelectedChangeRequest && (
          <div className="space-y-3 border-t pt-3">
            <div>
              <h5 className="font-semibold">{visibleSelectedChangeRequest.request.title}</h5>
              <p className="text-xs text-muted-foreground">
                {visibleSelectedChangeRequest.request.description}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Status: {visibleSelectedChangeRequest.request.status} · Branch:{" "}
                {visibleSelectedChangeRequest.request.sourceBranchName}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Added nodes</p>
                <p className="text-xl font-semibold">{selectedDiff.added.length}</p>
              </div>
              <div className="rounded-lg bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Changed nodes</p>
                <p className="text-xl font-semibold">{selectedDiff.changed.length}</p>
              </div>
              <div className="rounded-lg bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Removed nodes</p>
                <p className="text-xl font-semibold">{selectedDiff.removed.length}</p>
              </div>
            </div>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {selectedDiff.added.map((node) => (
                <div
                  key={String(node.id)}
                  className="rounded-md border border-emerald-500/30 p-3 text-sm space-y-1"
                >
                  <Badge variant="outline">Added</Badge>
                  <p className="font-medium">
                    {String(node.question_text ?? node.result_text ?? node.id)}
                  </p>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">
                    {JSON.stringify(node, null, 2)}
                  </pre>
                </div>
              ))}
              {selectedDiff.changed.map((change) => (
                <div
                  key={change.id}
                  className="rounded-md border border-primary/30 p-3 text-sm space-y-2"
                >
                  <Badge variant="outline">Changed · {change.id}</Badge>
                  <div className="grid gap-2 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-semibold text-muted-foreground">Before</p>
                      <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">
                        {JSON.stringify(change.before, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-semibold text-muted-foreground">Proposed</p>
                      <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">
                        {JSON.stringify(change.after, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              ))}
              {selectedDiff.removed.map((node) => (
                <div
                  key={String(node.id)}
                  className="rounded-md border border-destructive/30 p-3 text-sm space-y-1"
                >
                  <Badge variant="outline">Removed</Badge>
                  <p className="font-medium">
                    {String(node.question_text ?? node.result_text ?? node.id)}
                  </p>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">
                    {JSON.stringify(node, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <h6 className="text-sm font-semibold">Review discussion</h6>
              {visibleSelectedChangeRequest.comments.map((comment) => (
                <div key={comment.id} className="rounded-lg bg-muted/40 p-2 text-sm">
                  <p>{comment.body}</p>
                  {comment.nodeId && (
                    <p className="text-[11px] text-muted-foreground mt-1">Node: {comment.nodeId}</p>
                  )}
                </div>
              ))}
              <div className="flex flex-wrap gap-2" aria-label="Review comment starters">
                {[
                  ["Gap to investigate", "Gap to investigate: "],
                  ["Alternative approach", "Alternative approach: "],
                  ["Evidence or source", "Evidence or source needed: "],
                  ["Next action", "Suggested next action: "],
                ].map(([label, prefix]) => (
                  <Button
                    key={label}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reviewBusy}
                    onClick={() =>
                      setReviewNote((current) =>
                        current ? `${current.trimEnd()}\n\n${prefix}` : prefix,
                      )
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <label className="block space-y-1 text-xs text-muted-foreground">
                Attach feedback to a Brain node (optional)
                <select
                  value={reviewNodeId}
                  onChange={(event) => setReviewNodeId(event.target.value)}
                  className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground"
                >
                  <option value="">General proposal feedback</option>
                  {(visibleSelectedChangeRequest.proposedSnapshot.nodes ?? []).map((node) => {
                    const id = String(node.id ?? "");
                    const label = String(
                      node.question_text ?? node.result_text ?? node.id ?? "Brain node",
                    );
                    return (
                      <option key={id} value={id}>
                        {label.slice(0, 100)}
                      </option>
                    );
                  })}
                </select>
              </label>
              <textarea
                value={reviewNote}
                onChange={(event) => setReviewNote(event.target.value)}
                rows={3}
                maxLength={10000}
                placeholder="Explain what should improve, ask for evidence, share a source or propose another direction…"
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!reviewNote.trim() || reviewBusy}
                onClick={() => void handleReviewComment()}
              >
                Add contextual feedback
              </Button>
            </div>
            {["open", "changes_requested", "conflicted"].includes(
              visibleSelectedChangeRequest.request.status,
            ) && (
              <div className="flex flex-wrap gap-2 border-t pt-3">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reviewBusy}
                  onClick={() => void handleChangeRequestDecision("changes_requested")}
                >
                  Request changes
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={reviewBusy}
                  onClick={() => void handleChangeRequestDecision("rejected")}
                >
                  Reject proposal
                </Button>
                <Button
                  size="sm"
                  disabled={
                    reviewBusy || visibleSelectedChangeRequest.request.status === "conflicted"
                  }
                  onClick={() => void handleMergeChangeRequest()}
                >
                  {reviewBusy ? "Working…" : "Approve & merge into main"}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
        Access is per Brain and can be revoked by you. A mentorship or expert connection alone never
        grants access. No edit can enter the main Brain without your review and approval.
      </div>
    </div>
  );
}

interface BrainDrawerProps {
  brain: Brain | null;
  isOpen: boolean;
  onClose: () => void;
  onLaunch: (
    brain: Brain,
    snapshot?: { brainId: string; branchId: string; nodes: Node[]; rootNodeId: string | null },
  ) => void;
  onDelete: (brainId: string) => Promise<BrainDeletionResult>;
  onExport: (
    brain: Brain,
    snapshot?: {
      brainId: string;
      branchId: string;
      branch: Pick<import("@/lib/types").Branch, "id" | "name" | "brain_id" | "isMain">;
      nodes: Node[];
      rootNodeId: string | null;
    },
  ) => void;
  onFork?: (brain: Brain) => void;
  onUpdated?: () => void;
}

export function BrainDrawer({
  brain,
  isOpen,
  onClose,
  onLaunch,
  onDelete,
  onExport,
  onUpdated,
  onFork,
}: BrainDrawerProps) {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [rootNodeId, setRootNodeId] = useState<string | null>(null);
  const [isSavingBranch, setIsSavingBranch] = useState(false);
  const [branchSaveError, setBranchSaveError] = useState<string | null>(null);
  const deleteInProgress = useRef(false);
  const [loadState, setLoadState] = useState<{
    id: string;
    branchId: string;
    error?: string;
  } | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isBranchManagerOpen, setIsBranchManagerOpen] = useState(false);
  const [isStarred, setIsStarred] = useState(false);
  // Publish flow: brain → scrape → edit → publish (Skill or Habit).
  // extractMode is null when the modal is closed; "skill" | "habit" when open.
  const [extractMode, setExtractMode] = useState<ExtractMode | null>(null);
  // BUG FIX: these useState calls MUST be before the `if (!brain) return null`
  // early return. Previously they were at line 97, AFTER the early return —
  // when `brain` flipped from null→object, the component suddenly called 3
  // more hooks → React error #310 ("Rendered more hooks than during the
  // previous render").
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const selectedBrainIsLocal = Boolean(brain && isOwnedLocalBrain(brain, ownerId));
  const repoOwnerId = selectedBrainIsLocal ? ownerId ?? "" : "";

  const {
    branches,
    versions,
    pullRequests,
    activeBranch,
    activeBranchId,
    loadError,
    isLocalBrain,
    createBranch,
    switchBranch,
    deleteBranch,
    renameBranch,
    setDefaultBranch,
    createTag,
    previewBranchMerge,
    mergeBranch,
  } = useBrainRepo(brain?.id || "", repoOwnerId);

  // --- Settings (restored, real wiring) ---
  const draftSourceKey = `${brain?.id ?? ""}\0${brain?.title ?? ""}\0${brain?.description ?? ""}`;
  const [loadedDraftKey, setLoadedDraftKey] = useState(draftSourceKey);
  const [nameDraft, setNameDraft] = useState(brain?.title ?? "");
  const [descDraft, setDescDraft] = useState(brain?.description ?? "");
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [unfreezeConfirm, setUnfreezeConfirm] = useState(false);
  const brainListSourceKey = `${ownerId ?? ""}\0${brain?.id ?? ""}`;
  const [loadedBrainListKey, setLoadedBrainListKey] = useState(brainListSourceKey);
  const [brainLists, setBrainLists] = useState<BrainList[]>(() =>
    ownerId ? loadBrainLists(ownerId) : [],
  );
  const [newListName, setNewListName] = useState("");
  if (loadedBrainListKey !== brainListSourceKey) {
    setLoadedBrainListKey(brainListSourceKey);
    setBrainLists(ownerId ? loadBrainLists(ownerId) : []);
  }
  const canEditBrain = isOwnedLocalBrain(brain, ownerId);
  const activeOwnerId = ownerId ?? "";
  if (loadedDraftKey !== draftSourceKey) {
    setLoadedDraftKey(draftSourceKey);
    setNameDraft(brain?.title ?? "");
    setDescDraft(brain?.description ?? "");
  }
  const saveSettings = async (updates: Partial<Brain>) => {
    if (!brain || !ownerId || !isOwnedLocalBrain(brain, ownerId)) return;
    setSettingsBusy(true);
    try {
      await saveBrainGuarded({ ...brain, ...updates }, nodes, ownerId);
      onUpdated?.();
      toast({ title: "Settings saved", description: "Stored in this browser (local state)." });
    } catch (error) {
      toast({
        title: "Settings not saved",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSettingsBusy(false);
    }
  };

  const selectedBrainId = brain?.id;

  useEffect(() => {
    if (!selectedBrainId || !isOpen || !ownerId || !selectedBrainIsLocal) return;
    let cancelled = false;
    loadBrainData(selectedBrainId, ownerId)
      .then(async (data) => {
        if (!data || !isOwnedLocalBrain(data.brain, ownerId)) {
          throw new Error("Only a Brain owned by the active account can be opened in the local editor.");
        }
        if (!activeBranchId) {
          if (loadError) throw new Error(loadError);
          return;
        }
        const snapshot = await idb.readLocalBrainBranchSnapshot<
          Brain,
          import("@/lib/types").Branch,
          Node
        >(selectedBrainId, activeBranchId, ownerId);
        if (cancelled) return;
        if (snapshot.brain.id !== data.brain.id)
          throw new Error("The selected Brain changed while loading its branch.");
        setNodes(snapshot.nodes);
        setBranchSaveError(null);
        setRootNodeId(snapshot.rootNodeId);
        setLoadState({ id: selectedBrainId, branchId: activeBranchId });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setNodes([]);
          setRootNodeId(null);
          setLoadState({
            id: selectedBrainId,
            branchId: activeBranchId,
            error:
              error instanceof Error ? error.message : "Could not load the selected Brain branch.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBrainId, isOpen, loadAttempt, ownerId, activeBranchId, loadError, selectedBrainIsLocal]);

  if (!brain || !selectedBrainIsLocal) return null;
  const expectedBranchId = activeBranchId || "remote";
  const dataReady =
    selectedBrainIsLocal &&
    loadState?.id === brain.id &&
    loadState?.branchId === expectedBranchId &&
    !loadState.error &&
    !loadError;

  const handleCompareLocalBranch = async (branchId: string) => {
    if (!ownerId) throw new Error("A verified local owner is required.");
    return idb.compareLocalBrainBranches(brain.id, branchId, ownerId);
  };

  const handleMergeLocalBranch = async (
    branchId: string,
    strategy: Parameters<typeof mergeBranch>[1],
  ) => {
    if (!ownerId) throw new Error("A verified local owner is required.");
    const result = await mergeBranch(branchId, strategy);
    if (result.status === "merged") {
      // The hook consumed the source branch and updated its metadata. Reload
      // the editor as well so its in-memory main snapshot cannot go stale.
      setLoadAttempt((attempt) => attempt + 1);
      onUpdated?.();
    }
    return result;
  };

  const handleRenameLocalBranch = async (branchId: string, name: string) => {
    await renameBranch(branchId, name);
    // Rename canonicalizes legacy node.branch_id values in IndexedDB.
    // Reload the selected branch so the in-memory editor/runtime snapshot
    // cannot keep references to the old branch name.
    setLoadAttempt((attempt) => attempt + 1);
  };

  const handleSaveBranchNodes = async () => {
    if (!ownerId || !activeBranchId || !dataReady || isSavingBranch) return;
    setIsSavingBranch(true);
    setBranchSaveError(null);
    try {
      await saveBrainGuardedBranch(brain, activeBranchId, nodes, rootNodeId, ownerId);
      setLoadState({ id: brain.id, branchId: activeBranchId });
      toast({
        title: "Local branch saved",
        description: `Saved ${nodes.length} node(s) to ${activeBranch}; other branches and the shared cloud copy were not changed.`,
      });
      onUpdated?.();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not save this local Brain branch.";
      setBranchSaveError(message);
      toast({ title: "Branch save blocked", description: message, variant: "destructive" });
    } finally {
      setIsSavingBranch(false);
    }
  };

  const activeBranchRecord = branches.find((branch) => branch.id === activeBranchId);
  const visibleNodes = dataReady ? nodes : [];
  const tags = (brain.category || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const qNodes = visibleNodes.filter((n) => n.node_type === "question").length;
  const oNodes = visibleNodes.filter((n) => n.node_type === "outcome").length;

  const handleDeleteConfirm = async () => {
    if (deleteInProgress.current) return;
    deleteInProgress.current = true;
    triggerHaptic("warning");
    try {
      await onDelete(brain.id);
      onClose();
      toast({
        title: "Brain and nodes removed from this device",
        description: "Cloud deletion is paused; any cloud copy remains and may reappear.",
      });
    } catch (error) {
      toast({
        title: "Could not delete brain",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      deleteInProgress.current = false;
    }
  };

  const handleShareLink = async () => {
    triggerHaptic("selection");
    try {
      const url = preparePortableBrainShare(
        { ...brain, root_node_id: rootNodeId },
        visibleNodes,
        ownerId,
        window.location.origin,
        window.location.pathname,
      );
      if (url.length > SHARE_URL_WARN_LENGTH) {
        toast({
          title: "Large portable link",
          description: `This exported Brain link is ${Math.round(url.length / 1024)} KB. Some messaging apps may truncate it; it is not a cloud-hosted share.`,
          variant: "destructive",
        });
      }
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        const el = document.createElement("textarea");
        el.value = url;
        el.readOnly = true;
        el.style.position = "fixed";
        el.style.left = "-9999px";
        el.style.opacity = "0";
        document.body.appendChild(el);
        el.select();
        const copied = document.execCommand("copy");
        document.body.removeChild(el);
        if (!copied)
          throw new Error(
            "Clipboard access was blocked. Open Library → Share marker to select the link manually.",
          );
      }
      toast({
        title: "Portable link copied",
        description:
          "Anyone with this link can import an independent Brain copy. This does not publish the Brain or sync later edits.",
      });
    } catch (error) {
      toast({
        title: "Could not create portable Brain link",
        description: error instanceof Error ? error.message : "The Brain was not exported.",
        variant: "destructive",
      });
    }
  };

  const handleToggleVisibility = async () => {
    triggerHaptic("selection");
    if (!ownerId || !isOwnedLocalBrain(brain, ownerId)) {
      toast({ title: "Brain update blocked", description: "Only an owned local Brain can be changed.", variant: "destructive" });
      return;
    }
    // This changes only a local-library marker. It never uploads or publishes
    // the Brain; the transaction rechecks ownership at the actual write.
    try {
      const updatedBrain = await idb.updateOwnedBrain<Brain>(brain.id, ownerId, (current) => ({
        ...current,
        repo_status: current.repo_status === "public_repo" ? "private" : "public_repo",
      }));
      toast(getLocalBrainStatusChangeCopy(updatedBrain.title, updatedBrain.repo_status === "public_repo"));
      onUpdated?.();
    } catch (error) {
      toast({
        title: "Brain update blocked",
        description: error instanceof Error ? error.message : "The Brain could not be updated.",
        variant: "destructive",
      });
    }
  };

  const toggleStar = () => {
    triggerHaptic("light");
    setIsStarred(!isStarred);
    toast({
      title: !isStarred ? "Starred for this view" : "Unstarred for this view",
      description: !isStarred
        ? `${brain.title} is starred only while this view remains open.`
        : `${brain.title} is no longer starred in this view.`,
    });
  };

  return (
    <Sheet open={isOpen} onOpenChange={onClose}>
      <SheetContent className="w-full sm:max-w-xl border-l-border bg-card/95 backdrop-blur-xl flex flex-col h-full overflow-hidden p-0">
        <div className="p-6 pb-0 border-b border-border/50 text-left">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Network className="w-5 h-5 text-primary" />
              <span className="font-mono text-xs text-primary uppercase tracking-wider">
                Brain Profile
              </span>
              {brain.repo_status === "public_repo" && (
                <Badge
                  variant="outline"
                  className="text-[10px] font-mono text-emerald-500 border-emerald-500/20 bg-emerald-500/10"
                >
                  Share marker (local)
                </Badge>
              )}
            </div>

            {/* Header Actions */}
            <div className="flex items-center border rounded-md overflow-hidden bg-background shadow-sm">
              <Button
                variant="ghost"
                size="sm"
                className={`rounded-none h-8 px-3 gap-1.5 hover:bg-muted ${isStarred ? "text-yellow-500 hover:text-yellow-600" : ""}`}
                onClick={toggleStar}
              >
                <Star className={`w-3.5 h-3.5 ${isStarred ? "fill-current" : ""}`} />
                <span className="text-xs font-medium">{isStarred ? "Starred" : "Star"}</span>
              </Button>
              <div className="w-px h-8 bg-border" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="rounded-none h-8 px-2 hover:bg-muted"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72" data-testid="brain-lists-menu">
                  <DropdownMenuLabel>
                    Brain lists
                    <span className="block text-[10px] font-normal normal-case text-muted-foreground">Saved on this device.</span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {brainLists.length === 0 && (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">No lists yet — create one below.</div>
                  )}
                  {brainLists.map((list) => (
                    <DropdownMenuCheckboxItem
                      key={list.id}
                      checked={list.brainIds.includes(brain.id)}
                      onCheckedChange={() => {
                        if (!ownerId) return;
                        try {
                          setBrainLists(toggleBrainInList(ownerId, list.id, brain.id));
                        } catch (error) {
                          toast({ title: "List not updated", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
                        }
                      }}
                    >
                      <span className="flex-1 truncate">{list.name}</span>
                      <span className="text-[10px] text-muted-foreground">{list.brainIds.length}</span>
                    </DropdownMenuCheckboxItem>
                  ))}
                  <DropdownMenuSeparator />
                  <div className="flex items-center gap-1 p-2">
                    <Input
                      value={newListName}
                      placeholder="New list name"
                      maxLength={80}
                      className="h-8"
                      onChange={(e) => setNewListName(e.target.value)}
                    />
                    <Button
                      size="sm"
                      className="h-8"
                      disabled={!newListName.trim() || !ownerId}
                      onClick={() => {
                        if (!ownerId) return;
                        try {
                          setBrainLists(createBrainList(ownerId, newListName));
                          setNewListName("");
                        } catch (error) {
                          toast({ title: "List not created", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
                        }
                      }}
                    >
                      Create
                    </Button>
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <SheetTitle className="text-2xl font-bold tracking-tight mb-3">{brain.title}</SheetTitle>

          {/* Brain Statistics — only show REAL data, not fake social proof.
              The old code showed hardcoded 128 stars / 34 forks / 56 watching
              which was misleading. Now we show only the real branch count. */}
          <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground mb-4 font-medium">
            <button
              type="button"
              className="flex items-center gap-1.5 hover:text-foreground cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
              onClick={() => setIsBranchManagerOpen(true)}
            >
              <GitBranch className="w-4 h-4" /> {branches.length} branch
              {branches.length === 1 ? "" : "es"}
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 hover:text-foreground cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
              onClick={() => setIsBranchManagerOpen(true)}
            >
              <TagIcon className="w-4 h-4" /> {tags.length} tag{tags.length === 1 ? "" : "s"}
            </button>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <Activity className="w-4 h-4" /> {nodes.length} node{nodes.length === 1 ? "" : "s"}
            </div>
          </div>
        </div>

        {!dataReady && (
          <div
            role={
              loadState?.id === brain.id &&
              loadState?.branchId === activeBranchId &&
              loadState.error
                ? "alert"
                : "status"
            }
            className="px-6 py-3 text-sm text-muted-foreground"
          >
            {loadState?.id === brain.id &&
            loadState?.branchId === activeBranchId &&
            loadState.error ? (
              <>
                {loadState.error}{" "}
                <Button size="sm" variant="outline" onClick={() => setLoadAttempt((n) => n + 1)}>
                  Retry
                </Button>
              </>
            ) : loadError ? (
              loadError
            ) : (
              "Loading the selected local branch…"
            )}
          </div>
        )}
        {brain.releaseImmutability === true && (
          <div className="mx-6 mt-4 rounded-[10px] border border-[#B55736]/40 bg-[#F5E8E2] px-3 py-2 text-xs text-muted-foreground" data-testid="frozen-banner">
            This Brain is frozen on this device (Release Immutability): saved content cannot change until an owner unfreezes it in Settings. Local state.
          </div>
        )}
        {brain.releaseImmutability === true && (
          <div className="mx-6 mt-4 rounded-[10px] border border-[#B55736]/40 bg-[#F5E8E2] px-3 py-2 text-xs text-muted-foreground" data-testid="frozen-banner">
            This Brain is frozen on this device (Release Immutability): saved content cannot change until an owner unfreezes it in Settings. Local state.
          </div>
        )}
        <Tabs defaultValue="overview" className="flex-1 flex flex-col overflow-hidden">
          <TabsList className="w-full rounded-none justify-start px-2 border-b bg-transparent h-12 overflow-x-auto flex-nowrap hide-scrollbar">
            <TabsTrigger
              value="overview"
              className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 whitespace-nowrap"
            >
              Overview
            </TabsTrigger>
            <TabsTrigger
              value="edit"
              disabled={!activeBranchId}
              className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 whitespace-nowrap"
            >
              Edit nodes
            </TabsTrigger>
            <TabsTrigger
              value="connections"
              className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 gap-2 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" /> Connections
            </TabsTrigger>
            <TabsTrigger
              value="vc"
              className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 gap-2 whitespace-nowrap"
            >
              <GitBranch className="w-4 h-4" /> Agentic VC
            </TabsTrigger>
            <TabsTrigger
              value="collaboration"
              className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 gap-2 whitespace-nowrap"
            >
              <Users className="w-4 h-4" /> Work with Experts
            </TabsTrigger>
            {brain.wikisEnabled !== false && (
              <TabsTrigger value="wiki" className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 whitespace-nowrap">Wikis</TabsTrigger>
            )}
            {brain.issuesEnabled !== false && (
              <TabsTrigger value="issues" className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 whitespace-nowrap">Issues</TabsTrigger>
            )}
            {brain.discussionsEnabled !== false && (
              <TabsTrigger value="discussions" className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 whitespace-nowrap">Discussions</TabsTrigger>
            )}
            <TabsTrigger value="settings" className="data-[state=active]:bg-muted/50 data-[state=active]:shadow-none h-9 gap-2 whitespace-nowrap">
              <Settings className="w-4 h-4" /> Settings
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="flex-1 overflow-y-auto m-0 p-6 space-y-6">
            {/* Overview Controls Row */}
            <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pb-2 border-b border-border/50">
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Select value={activeBranch} onValueChange={switchBranch}>
                  <SelectTrigger className="w-[180px] h-9 bg-muted/30 font-mono text-xs">
                    <div className="flex items-center gap-2">
                      <GitBranch className="w-3.5 h-3.5" />
                      <SelectValue placeholder="Branch" />
                    </div>
                  </SelectTrigger>
                  <SelectContent>
                    <DropdownMenuLabel className="text-xs font-semibold px-2 py-1.5 text-muted-foreground uppercase">
                      Branches
                    </DropdownMenuLabel>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.name} className="font-mono text-xs">
                        {b.name}
                      </SelectItem>
                    ))}
                    <DropdownMenuSeparator />
                    <Button
                      variant="ghost"
                      className="w-full justify-start h-8 px-2 text-xs"
                      onClick={(e) => {
                        e.preventDefault();
                        setIsBranchManagerOpen(true);
                      }}
                    >
                      View all branches
                    </Button>
                  </SelectContent>
                </Select>
              </div>

              <Button
                size="sm"
                variant="outline"
                className="h-9 gap-2 w-full sm:w-auto"
                disabled={!dataReady || !activeBranchId}
                onClick={() =>
                  activeBranchRecord &&
                  onExport(brain, {
                    brainId: brain.id,
                    branchId: activeBranchId,
                    branch: {
                      id: activeBranchRecord.id,
                      name: activeBranchRecord.name,
                      brain_id: activeBranchRecord.brain_id,
                      isMain: activeBranchRecord.isMain,
                    },
                    nodes: visibleNodes,
                    rootNodeId,
                  })
                }
              >
                <Download className="w-4 h-4" /> Export JSON
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="h-9 px-2 hidden sm:flex">
                    <MoreHorizontal className="w-4 h-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setIsBranchManagerOpen(true)}>
                    Branches
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setIsBranchManagerOpen(true)}>
                    Tags & branches
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div className="space-y-3 mt-4">
              <h4 className="text-xs font-mono text-muted-foreground uppercase tracking-widest">
                Parameters
              </h4>
              <p className="text-sm text-foreground/90 leading-relaxed bg-muted/30 p-4 rounded-md border border-border/50">
                {brain.description || "No description provided."}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              {tags.map((tag, i) => (
                <Badge
                  key={i}
                  variant="outline"
                  className="bg-secondary/10 text-secondary border-secondary/20 font-mono text-[10px] uppercase"
                >
                  {tag}
                </Badge>
              ))}
            </div>

            <div className="space-y-3">
              <h4 className="text-xs font-mono text-muted-foreground uppercase tracking-widest">
                Topology Stats
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="bg-background border border-border/50 p-4 rounded-[16px] flex flex-col items-center justify-center text-center">
                  <Activity className="w-5 h-5 text-muted-foreground mb-2" />
                  <span className="text-xl font-bold text-foreground">{nodes.length}</span>
                  <span className="text-[10px] font-mono text-muted-foreground uppercase tracking-wider mt-1">
                    Total Nodes
                  </span>
                </div>
                <div className="bg-background border border-border/50 p-4 rounded-[16px] flex flex-col items-center justify-center text-center">
                  <GitCommit className="w-5 h-5 text-primary mb-2" />
                  <span className="text-xl font-bold text-foreground">{qNodes}</span>
                  <span className="text-[10px] font-mono text-primary uppercase tracking-wider mt-1">
                    Decisions
                  </span>
                </div>
                <div className="bg-background border border-border/50 p-4 rounded-[16px] flex flex-col items-center justify-center text-center col-span-2 sm:col-span-1">
                  <Target className="w-5 h-5 text-secondary mb-2" />
                  <span className="text-xl font-bold text-foreground">{oNodes}</span>
                  <span className="text-[10px] font-mono text-secondary uppercase tracking-wider mt-1">
                    Outcomes
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-3 py-4 sm:justify-start">
              {brain.isTemplate === true && onFork && (
                <Button
                  variant="outline"
                  disabled={!dataReady}
                  onClick={() => { triggerHaptic("success"); void trackEvent("brain_forked", { brainId: brain.id, source: "brain_drawer", via: "template" }); onFork(brain); }}
                  className="w-full h-11 gap-2"
                >
                  <Sparkles className="w-4 h-4" /> Use template — create a new Brain from it
                </Button>
              )}
              <Button
                disabled={!dataReady}
                onClick={() => {
                  triggerHaptic("success");
                  void trackEvent("brain_launch", {
                    brainId: brain.id,
                    source: "brain_drawer",
                    branchId: activeBranchId || undefined,
                  });
                  onLaunch(
                    brain,
                    activeBranchId
                      ? {
                          brainId: brain.id,
                          branchId: activeBranchId,
                          nodes: visibleNodes,
                          rootNodeId,
                        }
                      : undefined,
                  );
                }}
                className="w-full h-12 text-base font-semibold shadow-primary/20 shadow-lg"
              >
                <Play className="w-5 h-5 mr-2 fill-current" /> Run Brain
              </Button>
              <div className="grid grid-cols-2 gap-2 w-full">
                <Button
                  disabled={!dataReady}
                  onClick={() => setIsChatOpen(true)}
                  className="w-full h-10 text-sm font-semibold border-primary/50 text-primary hover:bg-primary/10"
                  variant="outline"
                >
                  <MessageSquare className="w-4 h-4 mr-2" /> Chat Mode
                </Button>
                <Button
                  variant="outline"
                  disabled={!dataReady || !activeBranchId}
                  onClick={handleShareLink}
                  className="w-full h-10 text-sm border-primary/30 text-primary hover:bg-primary/10"
                >
                  <Link2 className="w-4 h-4 mr-2" /> Share Link
                </Button>
              </div>

              {/* Publish section — extract this brain's knowledge as a public Skill or Habit.
                  Only shown when the brain has outcome nodes (i.e., it has recommendations
                  worth extracting). This is the brain → scrape → edit → publish flow. */}
              {oNodes > 0 && (
                <div className="rounded-xl border border-primary/25 bg-primary/5 p-3">
                  <p className="text-xs font-semibold text-primary uppercase tracking-wide mb-2">
                    Publish this brain's knowledge
                  </p>
                  <p className="text-xs text-muted-foreground mb-3">
                    Found this brain helpful? Extract its steps as a reusable Skill or Habit — other
                    users can find it while building their own brains.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 border-primary/40 text-primary hover:bg-primary/10"
                      onClick={() => setExtractMode("skill")}
                    >
                      <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                      Extract Skill
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 border-primary/40 text-primary hover:bg-primary/10"
                      onClick={() => setExtractMode("habit")}
                    >
                      <Rocket className="w-3.5 h-3.5 mr-1.5" />
                      Extract Habit
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="edit" className="flex-1 overflow-y-auto m-0 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3">
              <div className="min-w-0">
                <h3 className="font-semibold">Local branch editor</h3>
                <p className="text-xs text-muted-foreground">
                  Editing <span className="font-mono font-semibold">{activeBranch || "—"}</span>.
                  Changes are saved only to this device and this branch.
                </p>
              </div>
              <Badge variant="outline">Device only</Badge>
            </div>
            {branchSaveError && (
              <p role="alert" className="text-sm text-destructive">
                {branchSaveError}
              </p>
            )}
            {dataReady && activeBranchId ? (
              <>
                <NodeEditor
                  nodes={visibleNodes}
                  setNodes={setNodes}
                  rootNodeId={rootNodeId}
                  setRootNodeId={setRootNodeId}
                  brainId={brain.id}
                  brainTitle={brain.title}
                  branchId={activeBranchId}
                />
                <div className="sticky bottom-0 flex justify-end border-t bg-background/95 py-3 backdrop-blur">
                  <Button
                    onClick={() => void handleSaveBranchNodes()}
                    disabled={isSavingBranch || !dataReady}
                  >
                    {isSavingBranch ? "Saving branch…" : `Save ${activeBranch} changes`}
                  </Button>
                </div>
              </>
            ) : isLocalBrain && loadError ? (
              <div
                role="alert"
                className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground"
              >
                {loadError}
              </div>
            ) : !isLocalBrain && dataReady ? (
              <div
                role="status"
                className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground"
              >
                This Brain is available as a cloud read-only copy on this device. Local branch
                editing and portable export require a Brain owned in this device's private library.
              </div>
            ) : (
              <div
                role={loadError ? "alert" : "status"}
                className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground"
              >
                {loadError || "Loading the selected branch before enabling edits…"}
              </div>
            )}
          </TabsContent>

          {/* Connections tab — link brains, add source refs, view related by tags */}
          <TabsContent value="connections" className="flex-1 overflow-y-auto m-0 p-6 space-y-6">
            <ConnectionsTab brain={brain} onUpdated={onUpdated} />
          </TabsContent>

          <TabsContent value="vc" className="flex-1 overflow-y-auto m-0 p-6 space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-border/50">
              <div>
                <h3 className="font-semibold text-lg flex items-center gap-2">
                  <FileArchive className="w-5 h-5 text-primary" /> Active Branch
                </h3>
                <span className="text-sm text-muted-foreground font-mono flex items-center gap-2 mt-1">
                  <GitBranch className="w-3 h-3" /> {activeBranch}
                </span>
              </div>
              <Button variant="outline" size="sm" onClick={() => setIsBranchManagerOpen(true)}>
                <GitBranch className="w-4 h-4 mr-2" /> Manage Branches
              </Button>
            </div>

            <div className="bg-primary/5 border border-primary/20 rounded-[16px] p-4 space-y-2">
              <h4 className="text-sm font-semibold flex items-center gap-2 text-primary">
                <BrainCircuit className="w-4 h-4" /> Real Human Coordination
              </h4>
              <p className="text-sm text-foreground">
                Connect an expert to selected Brains in your library. With your permission, they can
                inspect the reasoning, identify gaps, leave contextual feedback, suggest
                alternatives and propose edits on an isolated branch.
              </p>
              <p className="text-xs text-muted-foreground">
                You keep control of the main Brain. Experts work from permission-scoped snapshots on
                separate branches; comments and proposed edits are reviewed before anything is
                merged. Cloud collaboration remains feature-gated until the reviewed Supabase
                migration, private-media path and two-account staging checks are complete.
              </p>
            </div>

            <div className="space-y-4">
              <h4 className="text-sm font-semibold flex items-center gap-2">
                <GitCommit className="w-4 h-4 text-emerald-500" /> Version History
              </h4>
              {versions.length === 0 ? (
                <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No persisted commits are available yet. Local edits are not represented as
                  recoverable version history.
                </div>
              ) : (
                <div className="space-y-3 relative border-l-2 border-border/50 ml-2 pl-4">
                  {versions.map((v) => (
                    <div key={v.id} className="relative group">
                      <div className="absolute -left-[23px] top-1.5 w-3 h-3 rounded-full bg-background border-2 border-primary" />
                      <div className="bg-card border p-3 rounded-md shadow-sm">
                        <div className="flex justify-between items-start mb-1">
                          <span className="font-medium text-sm text-foreground">{v.message}</span>
                          <span className="text-xs text-muted-foreground">
                            {v.created_at ? format(new Date(v.created_at), "MMM d, HH:mm") : "—"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-2">
                          <Badge
                            variant="outline"
                            className="text-[10px] font-mono h-5 bg-secondary/10 text-secondary border-secondary/20 uppercase"
                          >
                            {v.branch}
                          </Badge>
                          <span className="text-[10px] font-mono text-muted-foreground">
                            ID: {v.id}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-4 pt-4 border-t border-border/50">
              <h4 className="text-sm font-semibold flex items-center gap-2">
                <GitPullRequest className="w-4 h-4 text-primary" /> Pull Requests
              </h4>
              <div className="space-y-2">
                {pullRequests.map((pr) => (
                  <div key={pr.id} className="p-3 border rounded-md bg-muted/20">
                    <div className="flex justify-between items-start mb-1 gap-2">
                      <span className="font-medium text-sm text-foreground flex items-center gap-1.5">
                        <GitMerge className="w-4 h-4" /> {pr.title}
                      </span>
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {pr.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">{pr.source_branch} → {pr.target_branch}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Merged locally after your owner review in the branch manager. Server-backed diffs, comments and shared review remain unavailable.</p>
                  </div>
                ))}
                {pullRequests.length === 0 && (
                  <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                    No saved change requests yet. A real expert contribution will create an isolated
                    branch and a reviewable proposal; it will never overwrite this Brain's main
                    branch.
                  </div>
                )}
              </div>
              <Button
                className="w-full text-primary"
                variant="secondary"
                disabled
                title="Shared proposals require server-backed access grants, commits and review APIs."
              >
                <GitPullRequest className="w-4 h-4 mr-2" /> Propose Changes (shared review
                unavailable)
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="collaboration" className="flex-1 overflow-y-auto m-0 p-6 space-y-6">
            <BrainCollaborationPanel key={brain.id} brainId={brain.id} />
          </TabsContent>

          <TabsContent value="wiki" className="flex-1 overflow-y-auto m-0 p-6 space-y-4">
            <WikiPanel key={brain.id} brain={brain} activeOwnerId={activeOwnerId} />
          </TabsContent>
          <TabsContent value="issues" className="flex-1 overflow-y-auto m-0 p-6 space-y-4">
            <IssuesPanel key={brain.id} brain={brain} activeOwnerId={activeOwnerId} />
          </TabsContent>
          <TabsContent value="discussions" className="flex-1 overflow-y-auto m-0 p-6 space-y-4">
            <DiscussionsPanel key={brain.id} brain={brain} activeOwnerId={activeOwnerId} />
          </TabsContent>
          <TabsContent value="settings" className="flex-1 overflow-y-auto m-0 p-6 space-y-8">
            <div className="space-y-6">
              <div className="space-y-4">
                <h3 className="font-semibold text-lg border-b pb-2">General</h3>
                <div className="space-y-2">
                  <Label htmlFor="brain-name-input">Repository Name</Label>
                  <div className="flex gap-2">
                    <Input
                      id="brain-name-input"
                      value={nameDraft}
                      disabled={!canEditBrain || settingsBusy}
                      onChange={(e) => setNameDraft(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!canEditBrain || settingsBusy || !nameDraft.trim() || nameDraft.trim() === brain.title}
                      onClick={() => void saveSettings({ title: nameDraft.trim() })}
                    >
                      Save name
                    </Button>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="brain-desc-input">Description</Label>
                  <textarea
                    id="brain-desc-input"
                    className="min-h-[80px] w-full rounded-[10px] border border-[#E5DED2] bg-white px-3 py-2 text-sm"
                    value={descDraft}
                    disabled={!canEditBrain || settingsBusy}
                    onChange={(e) => setDescDraft(e.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEditBrain || settingsBusy || descDraft === brain.description}
                    onClick={() => void saveSettings({ description: descDraft })}
                  >
                    Save description
                  </Button>
                </div>
                <div className="space-y-2">
                  <Label>Default Branch</Label>
                  <Select
                    value={branches.find((b) => b.isMain)?.name ?? "main"}
                    onValueChange={(name) => {
                      void setDefaultBranch(name)
                        .then(() => {
                          toast({
                            title: "Default branch updated",
                            description: `${name} is now the default local branch.`,
                          });
                        })
                        .catch((error) => {
                          toast({
                            title: "Couldn't update default branch",
                            description:
                              error instanceof Error ? error.message : "Please try again.",
                            variant: "destructive",
                          });
                        });
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map((b) => (
                        <SelectItem key={`setting-${b.id}`} value={b.name}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Sets the default branch in this browser. It does not enable shared commits or
                    merges.
                  </p>
                </div>
              </div>
              <div className="space-y-4 pt-4">
                <h3 className="font-semibold text-lg border-b pb-2">Repository features</h3>
                <div className="space-y-3">
                  <label className="flex items-start gap-3 text-sm">
                    <Switch
                      checked={brain.isTemplate === true}
                      disabled={!canEditBrain || settingsBusy}
                      onCheckedChange={(checked) => void saveSettings({ isTemplate: checked })}
                    />
                    <span>
                      <strong>Template Brain</strong>
                      <span className="block text-xs text-muted-foreground">
                        Shows a "Use template" action on this Brain that copies its nodes into a new Brain you own.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-3 text-sm">
                    <Switch
                      checked={brain.releaseImmutability === true}
                      disabled={!canEditBrain || settingsBusy || (brain.releaseImmutability === true && !unfreezeConfirm)}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          void saveSettings({ releaseImmutability: true });
                        } else {
                          setUnfreezeConfirm(true);
                        }
                      }}
                    />
                    <span>
                      <strong>Release Immutability</strong>
                      <span className="block text-xs text-muted-foreground">
                        {brain.releaseImmutability === true
                          ? "Frozen: saved content cannot change on this device. Turn the switch off to unfreeze (explicit owner action — this drops immutability)."
                          : "Freezes this Brain's saved content on this device. Editable metadata stays editable; content edits are refused until you unfreeze."}
                      </span>
                      {brain.releaseImmutability === true && unfreezeConfirm && (
                        <span className="mt-2 flex items-center gap-2">
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={settingsBusy}
                            onClick={() => {
                              setUnfreezeConfirm(false);
                              void saveSettings({ releaseImmutability: false });
                            }}
                          >
                            Confirm unfreeze
                          </Button>
                          <Button variant="outline" size="sm" disabled={settingsBusy} onClick={() => setUnfreezeConfirm(false)}>
                            Keep frozen
                          </Button>
                        </span>
                      )}
                    </span>
                  </label>
                  <div className="rounded-[10px] border border-[#E5DED2] p-3 space-y-2">
                    <p className="text-xs font-medium">Workspace tabs</p>
                    <p className="text-xs text-muted-foreground">Turn off a tab to hide it from this Brain's Drawer. Data is kept.</p>
                    {([
                      { key: "wikisEnabled", label: "Wikis tab" },
                      { key: "issuesEnabled", label: "Issues tab" },
                      { key: "discussionsEnabled", label: "Discussions tab" },
                    ] as const).map((item) => (
                      <label key={item.key} className="flex items-center gap-2 text-sm">
                        <Switch
                          checked={brain[item.key] !== false}
                          disabled={!canEditBrain || settingsBusy}
                          onCheckedChange={(checked) => void saveSettings({ [item.key]: checked })}
                        />
                        {item.label}
                      </label>
                    ))}
                    {brain.wikisEnabled !== false && (
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-[#E5DED2]"
                          checked={brain.wikisRestrictedToOwner !== false}
                          disabled={!canEditBrain || settingsBusy}
                          onChange={(e) => void saveSettings({ wikisRestrictedToOwner: e.target.checked })}
                        />
                        Restrict wiki edits to the owner
                      </label>
                    )}
                  </div>
                  <div className="rounded-[10px] border border-[#E5DED2] p-3 space-y-2">
                    <p className="text-xs font-medium">Pull Requests policy</p>
                    <p className="text-xs text-muted-foreground">
                      Controls which merge strategies the branch manager offers. Merges combine full snapshots using branch provenance (no invented commit history):
                      squash replaces the default branch with the branch's nodes; merge commits keep both sides and record a merged Pull Request;
                      rebase lands the combined content without a merge record.
                    </p>
                    {([
                      { key: "allowMergeCommits", label: "Create merge commits" },
                      { key: "allowSquashMerging", label: "Squash and merge" },
                      { key: "allowRebaseMerging", label: "Rebase and merge" },
                    ] as const).map((item) => (
                      <label key={item.key} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-[#E5DED2]"
                          checked={item.key === "allowRebaseMerging" ? brain[item.key] === true : brain[item.key] !== false}
                          disabled={!canEditBrain || settingsBusy}
                          onChange={(e) => void saveSettings({ [item.key]: e.target.checked })}
                        />
                        {item.label}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="space-y-4 pt-4">
                <h3 className="font-semibold text-lg border-b border-destructive/20 pb-2 text-destructive">
                  Danger Zone
                </h3>
                <div className="border border-destructive/20 rounded-[16px] p-4 space-y-4 bg-destructive/5">
                  <div className="flex justify-between items-center gap-3 pb-4 border-b border-destructive/10">
                    <div className="min-w-0">
                      <div className="font-semibold">Local share marker</div>
                      <div className="text-xs text-muted-foreground">
                        {getLocalBrainStatusLabel(brain.repo_status)}. This marker is stored only in
                        this browser; it does not publish or upload the Brain.
                      </div>
                    </div>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0 border-destructive/30 hover:bg-destructive/10"
                        >
                          Change marker
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Change local share marker?</AlertDialogTitle>
                          <AlertDialogDescription>
                            {brain.repo_status === "public_repo"
                              ? "This removes the local share marker in this browser only. It does not revoke portable links or remove any separate server copy."
                              : "This adds a local share marker in this browser only. It does not upload the Brain or make it publicly discoverable. Use Share Link to create a portable import link."}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={handleToggleVisibility}>
                            Update local marker
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                  <div className="flex justify-between items-center pb-4 border-b border-destructive/10">
                    <div>
                      <div className="font-semibold">Branch protection</div>
                      <div className="text-xs text-muted-foreground">
                        Server-enforced branch protection is not available in the local-only
                        repository workspace yet.
                      </div>
                    </div>
                    <Badge variant="outline">Not connected</Badge>
                  </div>
                  <div className="flex justify-between items-center gap-3 pb-4 border-b border-destructive/10">
                    <div className="min-w-0">
                      <div className="font-semibold">Ownership transfer</div>
                      <div className="text-xs text-muted-foreground">
                        Unavailable until a verified, owner-authorized server transfer workflow is
                        implemented. Local metadata cannot transfer account ownership.
                      </div>
                    </div>
                    <Button variant="outline" size="sm" disabled>
                      Not available
                    </Button>
                  </div>
                  <div className="flex justify-between items-center gap-3 pb-4 border-b border-destructive/10">
                    <div className="min-w-0">
                      <div className="font-semibold">Archive protection</div>
                      <div className="text-xs text-muted-foreground">
                        Server-enforced archive and read-only protection are unavailable. Existing
                        archived markers are metadata only and do not prevent local edits.
                      </div>
                    </div>
                    <Button variant="outline" size="sm" disabled>
                      Not available
                    </Button>
                  </div>
                  <div className="flex justify-between items-center">
                    <div>
                      <div className="font-semibold text-destructive">Delete this Brain</div>
                      <div className="text-xs text-muted-foreground">
                        Once you delete a repository, there is no going back.
                      </div>
                    </div>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button variant="destructive" size="sm">
                          Delete Brain
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
                          <AlertDialogDescription>
                            This permanently removes {brain.title} and its nodes from this device.
                            Cloud deletion is paused, so any cloud copy remains and may reappear.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={handleDeleteConfirm}>
                            Delete
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </SheetContent>
      <BrainChatRuntime brain={brain} initialNodes={visibleNodes} isOpen={isChatOpen} onClose={() => setIsChatOpen(false)} />
      {/* Publish flow: brain → scrape → edit → preview → publish (Skill or Habit) */}
      {extractMode && (
        <SkillExtractModal
          brain={brain}
          nodes={visibleNodes}
          mode={extractMode}
          isOpen={extractMode !== null}
          onClose={() => setExtractMode(null)}
        />
      )}
      <BranchManagerSidebar
        isOpen={isBranchManagerOpen}
        onClose={() => setIsBranchManagerOpen(false)}
        brainId={brain.id}
        branches={branches}
        activeBranch={activeBranch}
        onSwitchBranch={switchBranch}
        onCreateBranch={createBranch}
        onDeleteBranch={deleteBranch}
        onRenameBranch={handleRenameLocalBranch}
        onCompareBranch={isLocalBrain ? handleCompareLocalBranch : undefined}
        onPreviewMerge={isLocalBrain ? previewBranchMerge : undefined}
        onMerge={isLocalBrain ? handleMergeLocalBranch : undefined}
        mergePolicy={{
          mergeCommits: brain.allowMergeCommits !== false,
          squash: brain.allowSquashMerging !== false,
          rebase: brain.allowRebaseMerging === true,
        }}
        onCreateTag={createTag}
      />
    </Sheet>
  );
}

/**
 * Connections tab — explicit brain-to-brain links, source references and
 * tag-based suggestions. Every local read and write is account-scoped.
 */
function safeSourceHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

function ConnectionsTab({ brain, onUpdated }: { brain: Brain; onUpdated?: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const activeOwnerRef = useRef(ownerId);
  useEffect(() => {
    activeOwnerRef.current = ownerId;
  }, [ownerId]);

  const canEditConnections = isOwnedLocalBrain(brain, ownerId);
  const scopeKey = ownerId && canEditConnections ? `${ownerId}:${brain.id}` : "";

  const [allBrainsState, setAllBrainsState] = useState<{ scopeKey: string; items: Brain[] }>({ scopeKey: "", items: [] });
  const [relatedByTagsState, setRelatedByTagsState] = useState<{ scopeKey: string; items: Brain[] }>({ scopeKey: "", items: [] });
  const [linkTargetState, setLinkTargetState] = useState<{ scopeKey: string; value: string }>({ scopeKey: "", value: "" });
  const [sourceUrlState, setSourceUrlState] = useState<{ scopeKey: string; value: string }>({ scopeKey: "", value: "" });
  const [sourceLabelState, setSourceLabelState] = useState<{ scopeKey: string; value: string }>({ scopeKey: "", value: "" });

  // Scope all visible local state by both owner and source Brain. A switch to
  // another account or Brain hides stale results in the same render, before
  // any asynchronous effect or storage request completes.
  const allBrains = canEditConnections && allBrainsState.scopeKey === scopeKey
    ? allBrainsState.items.filter((item) => isOwnedLocalBrain(item, ownerId) && item.id !== brain.id)
    : [];
  const relatedByTags = canEditConnections && relatedByTagsState.scopeKey === scopeKey
    ? relatedByTagsState.items.filter((item) => isOwnedLocalBrain(item, ownerId))
    : [];
  const linkTarget = linkTargetState.scopeKey === scopeKey ? linkTargetState.value : "";
  const sourceUrl = sourceUrlState.scopeKey === scopeKey ? sourceUrlState.value : "";
  const sourceLabel = sourceLabelState.scopeKey === scopeKey ? sourceLabelState.value : "";
  const setLinkTarget = (value: string) => setLinkTargetState({ scopeKey, value });
  const setSourceUrl = (value: string) => setSourceUrlState({ scopeKey, value });
  const setSourceLabel = (value: string) => setSourceLabelState({ scopeKey, value });

  useEffect(() => {
    let active = true;
    if (!ownerId || !canEditConnections || !scopeKey) return () => { active = false; };

    void (async () => {
      const all = await idb.getAllStrict<Brain>("brains");
      if (!active || activeOwnerRef.current !== ownerId) return;

      setAllBrainsState({
        scopeKey,
        items: all.filter((item) => isOwnedLocalBrain(item, ownerId) && item.id !== brain.id),
      });

      const { brainTags, getRelatedBrains } = await import("@/lib/related");
      const ownTags = brainTags({ tags: brain.tags, category: brain.category });
      if (!ownTags.length) {
        setRelatedByTagsState({ scopeKey, items: [] });
        return;
      }
      const related = await getRelatedBrains(ownTags, ownerId, brain.id);
      if (active && activeOwnerRef.current === ownerId) {
        setRelatedByTagsState({ scopeKey, items: related });
      }
    })().catch(() => {
      // Storage failure must not fall back to an unscoped read.
      if (active && activeOwnerRef.current === ownerId) {
        setAllBrainsState({ scopeKey, items: [] });
        setRelatedByTagsState({ scopeKey, items: [] });
      }
    });

    return () => { active = false; };
  }, [brain.id, brain.tags, brain.category, ownerId, canEditConnections, scopeKey]);

  const getOwnedSourceBrain = async (): Promise<Brain> => {
    if (!ownerId || activeOwnerRef.current !== ownerId || !isOwnedLocalBrain(brain, ownerId)) {
      throw new Error("Only the active account owner can edit local Brain connections.");
    }
    const current = await idb.getStrict<Brain>("brains", brain.id);
    if (!isOwnedLocalBrain(current, ownerId) || activeOwnerRef.current !== ownerId) {
      throw new Error("Brain ownership changed. Refresh before editing its connections.");
    }
    return current;
  };
  const updateBrain = async (update: (current: Brain) => Brain): Promise<Brain> => {
    if (!ownerId || activeOwnerRef.current !== ownerId || !isOwnedLocalBrain(brain, ownerId)) {
      throw new Error("Only the active account owner can edit local Brain connections.");
    }
    return idb.updateOwnedBrain<Brain>(brain.id, ownerId, (current) => {
      if (activeOwnerRef.current !== ownerId) {
        throw new Error("The account changed before the Brain connections could be updated.");
      }
      return update(current);
    });
  };

  const handleLinkBrain = async () => {
    if (!linkTarget) return;
    try {
      const current = await getOwnedSourceBrain();
      const target = await idb.getStrict<Brain>("brains", linkTarget);
      if (!canLinkLocalBrains(current, target, ownerId) || activeOwnerRef.current !== ownerId) {
        throw new Error("You can link only another Brain owned by the active account.");
      }

      const existing = current.related_brain_ids ?? [];
      if (existing.includes(linkTarget)) {
        toast({ title: "Already linked", description: "This Brain is already linked." });
        return;
      }

      await updateBrain((latest) => {
        if (!canLinkLocalBrains(latest, target, ownerId)) {
          throw new Error("You can link only another Brain owned by the active account.");
        }
        const latestExisting = latest.related_brain_ids ?? [];
        if (latestExisting.includes(linkTarget)) return latest;
        return {
          ...latest,
          related_brain_ids: [...latestExisting, linkTarget],
        };
      });
      if (activeOwnerRef.current !== ownerId) return;
      setLinkTarget("");
      toast({ title: "Brain linked", description: "The relationship is saved to this account's local Brain." });
      onUpdated?.();
    } catch (error) {
      toast({
        title: "Could not link Brain",
        description: error instanceof Error ? error.message : "Ownership could not be verified.",
        variant: "destructive",
      });
    }
  };

  const handleUnlinkBrain = async (id: string) => {
    try {
      const current = await getOwnedSourceBrain();
      const target = await idb.getStrict<Brain>("brains", id);
      if (!canLinkLocalBrains(current, target, ownerId) || activeOwnerRef.current !== ownerId) {
        throw new Error("The linked Brain is not owned by the active account.");
      }
      await updateBrain((latest) => ({
        ...latest,
        related_brain_ids: (latest.related_brain_ids ?? []).filter((item) => item !== id),
      }));
      if (activeOwnerRef.current !== ownerId) return;
      toast({ title: "Link removed" });
      onUpdated?.();
    } catch (error) {
      toast({
        title: "Could not remove link",
        description: error instanceof Error ? error.message : "Ownership could not be verified.",
        variant: "destructive",
      });
    }
  };

  const handleAddSource = async () => {
    if (!sourceUrl.trim()) return;
    const safeHref = safeSourceHttpUrl(sourceUrl);
    if (!safeHref) {
      toast({ title: "Invalid source URL", description: "Enter a valid http:// or https:// URL.", variant: "destructive" });
      return;
    }
    try {
      await getOwnedSourceBrain();
      const ref = { type: "url" as const, id: safeHref, label: sourceLabel.trim() || undefined };
      await updateBrain((latest) => ({
        ...latest,
        source_refs: [...(latest.source_refs ?? []), ref],
      }));
      if (activeOwnerRef.current !== ownerId) return;
      setSourceUrl("");
      setSourceLabel("");
      toast({ title: "Source added", description: "Attribution reference saved to this local Brain." });
      onUpdated?.();
    } catch (error) {
      toast({
        title: "Could not add source",
        description: error instanceof Error ? error.message : "Brain ownership could not be verified.",
        variant: "destructive",
      });
    }
  };

  const handleRemoveSource = async (idx: number) => {
    if (!Number.isInteger(idx) || idx < 0) return;
    try {
      await getOwnedSourceBrain();
      await updateBrain((current) => {
        const refs = [...(current.source_refs ?? [])];
        if (idx >= refs.length) throw new Error("The source reference no longer exists.");
        refs.splice(idx, 1);
        return { ...current, source_refs: refs };
      });
      if (activeOwnerRef.current !== ownerId) return;
      toast({ title: "Source removed" });
      onUpdated?.();
    } catch (error) {
      toast({
        title: "Could not remove source",
        description: error instanceof Error ? error.message : "Brain ownership could not be verified.",
        variant: "destructive",
      });
    }
  };

  const linkedBrains = allBrains.filter((item) => brain.related_brain_ids?.includes(item.id));

  return (
    <div className="space-y-6">
      {!canEditConnections && (
        <p role="note" className="rounded-lg border border-border/50 bg-muted/20 p-3 text-xs text-muted-foreground">
          Connections are account-local. Save a local copy owned by this account before linking Brains or changing source references.
        </p>
      )}

      {/* Explicit Brain links */}
      <div className="space-y-3">
        <h3 className="font-semibold text-sm flex items-center gap-2"><Network className="w-4 h-4 text-primary" /> Linked Brains</h3>
        <p className="text-xs text-muted-foreground">Explicit relationships to other Brains owned by this account. These are deliberate links, not tag-based auto-suggestions.</p>

        {linkedBrains.length > 0 && (
          <div className="space-y-2">
            {linkedBrains.map((item) => (
              <div key={item.id} className="flex items-center justify-between p-2 border border-border/50 rounded-lg bg-card">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{item.title}</p>
                  <p className="text-[10px] text-muted-foreground">{item.brain_type ?? "brain"} · {getLocalBrainStatusLabel(item.repo_status)}</p>
                </div>
                <Button variant="ghost" size="sm" className="text-xs text-muted-foreground hover:text-destructive shrink-0" onClick={() => void handleUnlinkBrain(item.id)} disabled={!canEditConnections}>
                  Unlink
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <Select value={linkTarget} onValueChange={setLinkTarget} disabled={!canEditConnections || allBrains.length === 0}>
            <SelectTrigger className="flex-1 h-9 text-sm"><SelectValue placeholder="Select a Brain to link…" /></SelectTrigger>
            <SelectContent>
              {allBrains.map((item) => (
                <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" onClick={() => void handleLinkBrain()} disabled={!canEditConnections || !linkTarget}>Link</Button>
        </div>
      </div>

      {/* Source references */}
      <div className="space-y-3">
        <h3 className="font-semibold text-sm flex items-center gap-2">
          <Link2 className="w-4 h-4 text-primary" /> Source References
        </h3>
        <p className="text-xs text-muted-foreground">
          Attribution links to external sources. Linking a source does not copy its content.
        </p>

        {brain.source_refs && brain.source_refs.length > 0 && (
          <div className="space-y-2">
            {brain.source_refs.map((ref, idx) => {
              const safeHref = safeSourceHttpUrl(ref.id);
              return (
                <div key={idx} className="flex items-center justify-between p-2 border border-border/50 rounded-lg bg-card">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{ref.label || ref.id}</p>
                    {safeHref ? (
                      <a href={safeHref} target="_blank" rel="noopener noreferrer" className="text-[10px] text-primary hover:underline truncate block">{ref.id}</a>
                    ) : (
                      <span className="text-[10px] text-muted-foreground truncate block">{ref.id}</span>
                    )}
                  </div>
                  <Button variant="ghost" size="sm" className="text-xs text-muted-foreground hover:text-destructive shrink-0" onClick={() => void handleRemoveSource(idx)} disabled={!canEditConnections}>
                    Remove
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Input placeholder="https://source-url.com" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} className="h-9 text-sm" disabled={!canEditConnections} />
          <div className="flex gap-2">
            <Input placeholder="Label (optional)" value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} className="flex-1 h-9 text-sm" disabled={!canEditConnections} />
            <Button size="sm" onClick={() => void handleAddSource()} disabled={!canEditConnections || !sourceUrl.trim()}>Add</Button>
          </div>
        </div>
      </div>

      {/* Tag-based related suggestions are account-local and read-only. */}
      {relatedByTags.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-semibold text-sm flex items-center gap-2"><TagIcon className="w-4 h-4 text-primary" /> Related by Tags</h3>
          <p className="text-xs text-muted-foreground">Your Brains sharing tags with this one. Suggestions only — link explicitly above if relevant.</p>
          <div className="space-y-2">
            {relatedByTags.map((item) => (
              <div key={item.id} className="p-2 border border-border/50 rounded-lg bg-muted/20">
                <p className="text-sm font-medium">{item.title}</p>
                <div className="flex flex-wrap gap-1 mt-1">
                  {(item.tags?.length ? item.tags : (item.category ?? "").split(",").map((t) => t.trim()).filter(Boolean)).slice(0, 5).map((tag) => (
                    <span key={tag} className="text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-primary/10 text-primary">{tag}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {canEditConnections && relatedByTags.length === 0 && !brain.tags?.length && !brain.category?.trim() && (
        <div className="text-center py-8 text-muted-foreground text-sm">
          <TagIcon className="w-8 h-8 mx-auto mb-2 opacity-30" />
          Add tags to this Brain to see tag-based related suggestions.
        </div>
      )}
    </div>
  );
}
