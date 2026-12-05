import { useState, useEffect, useCallback, useRef } from "react";
import {
  getOfflineQueue,
  getOfflineQueueStrict,
  getDeadLetterQueueStrict,
  actionsForOwner,
  summarizeOwnedQueue,
  getDeadLetterQueue,
  partitionDueActions,
  quarantineActions,
  quarantineOutcome,
  requiresManualSyncReview,
  recordFailure,
  reconcileSyncBatch,
  saveOfflineQueue,
  QueuedAction,
} from "@/lib/offline-sync";
import { useOnlineStatus } from "./use-online-status";
import { triggerHaptic } from "@/lib/device";
import { useToast } from "./use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { env } from "@/lib/env";
import { getAuthSession } from "@/lib/auth-token";
import { validateOfflinePostReplay } from "@/lib/offline-post-replay";
import { useAuth } from "@/components/auth/AuthContext";
import { createPost, toCreatePostInput } from "@/lib/api/feed";
import { saveBrain } from "@/lib/api/brains";
import type { Post, Brain, Node } from "@/lib/types";

export function useOfflineSync() {
  const status = useOnlineStatus();
  const isOnline = status === "online";
  const [queue, setQueue] = useState<QueuedAction[]>(getOfflineQueue);
  const [storageUnavailable, setStorageUnavailable] = useState(() => getOfflineQueueStrict() === null || getDeadLetterQueueStrict() === null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [authRetryAt, setAuthRetryAt] = useState(0);
  const syncingRef = useRef(false);
  const { user } = useAuth();
  const currentUserId = user?.uid;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Listen to queue changes
  useEffect(() => {
    const handleQueueChange = () => {
      const current = getOfflineQueueStrict();
      setStorageUnavailable(current === null || getDeadLetterQueueStrict() === null);
      if (current !== null) setQueue(current);
    };
    window.addEventListener("brainbuilder_queue_change", handleQueueChange);
    window.addEventListener("storage", handleQueueChange);
    return () => {
      window.removeEventListener("brainbuilder_queue_change", handleQueueChange);
      window.removeEventListener("storage", handleQueueChange);
    };
  }, []);

  /**
   * BUG-003 FIX: Real offline sync replay.
   *
   * Previously this function did `setTimeout(800); clearOfflineQueue()` — a
   * FAKE sync that silently discarded every queued action. Offline posts and
   * reactions were lost when the user came back online.
   *
   * Unsafe posts, brain edits and reaction toggles are held for manual review.
   * Comment and profile actions are also held: their local persistence,
   * ownership and replay contract have not been verified. A skipped queue
   * action is not proof of cloud persistence.
   * Failed actions are retained for retry or moved to attention storage.
   * Queue and quarantine storage are not atomic, and recovery UI is incomplete.
   */
  const syncNow = useCallback(async () => {
    const currentQueue = getOfflineQueueStrict();
    if (currentQueue === null || getDeadLetterQueueStrict() === null) {
      setStorageUnavailable(true);
      toast({ title: "Sync needs attention", description: "Recovery storage cannot be read. Do not clear browser data.", variant: "destructive" });
      return;
    }
    if (currentQueue.length === 0 || !isOnline || syncingRef.current) return;
    if (!env.apiEnabled) {
      // A local-only build cannot replay these actions. Preserve them for a
      // later cloud-enabled session rather than silently discarding work.
      return;
    }

    // Never replay a different user's work or legacy entries with no owner.
    if (!currentUserId) return;
    const { due } = partitionDueActions(actionsForOwner(currentQueue, currentUserId));
    if (due.length === 0) return;
    const session = await getAuthSession().catch(() => null);
    if (!session?.token || session.uid !== currentUserId) {
      setAuthRetryAt(Date.now() + 30_000);
      return;
    }
    if (syncingRef.current) return;
    syncingRef.current = true;
    setIsSyncing(true);
    try {
      triggerHaptic("medium");

      const succeeded: string[] = [];
      const retries: QueuedAction[] = [];
      const dead: QueuedAction[] = [];
      let skipped = 0;

      // HARDENED: only replay actions whose jittered backoff has elapsed.
      // Actions still waiting are carried over untouched — so a burst of
      // failures can't spin the loop or hammer a struggling API.
      for (const action of due) {
        const active = await getAuthSession().catch(() => null);
        if (!active?.token || active.uid !== currentUserId) {
          setAuthRetryAt(Date.now() + 30_000);
          break;
        }
        // Unsafe/ambiguous writes remain held until an account-scoped review
        // flow and the required server-side concurrency protections exist.
        if (requiresManualSyncReview(action)) { dead.push(action); continue; }
        try {
          const result = await replayAction(action, active.token, active.uid);
          succeeded.push(action.id);
          if (result === "skipped") skipped++;
        } catch {
          const { retry, dead: quarantined } = recordFailure(action);
          if (quarantined) {
            // Do not log request identifiers, payloads or upstream errors.
            console.warn("An offline action needs attention after repeated failures.");
            dead.push(quarantined);
          } else if (retry) {
            retries.push(retry);
          }
        }
      }

      // An enqueue may have happened during the network requests. Re-read the
      // queue and only update entries that are still present by their unique id.
      const latest = getOfflineQueueStrict();
      if (latest === null || getDeadLetterQueueStrict() === null) {
        setStorageUnavailable(true);
        toast({ title: "Sync needs attention", description: "Recovery storage cannot be read. Do not clear browser data.", variant: "destructive" });
        return;
      }
      const latestIds = new Set(latest.map((action) => action.id));
      const stillDead = dead.filter((action) => latestIds.has(action.id));
      const stored = quarantineActions(stillDead);
      const {deadIds, held} = quarantineOutcome(stillDead, stored);
      const nextQueue = reconcileSyncBatch(latest, succeeded, [...retries, ...held], deadIds);
      if (!saveOfflineQueue(nextQueue)) {
        setStorageUnavailable(true);
        toast({ title: "Sync needs attention", description: "Recovery storage could not be updated. Do not clear browser data.", variant: "destructive" });
        return;
      }
      setQueue(nextQueue);

      // Do not show a prior account's sync outcome after an account switch.
      const currentSession = await getAuthSession().catch(() => null);
      if (!currentSession?.token || currentSession.uid !== currentUserId) return;
      const syncedCount = succeeded.length - skipped;
      const {pending:ownPending, attention:ownAttention} = summarizeOwnedQueue(nextQueue, getDeadLetterQueue(), currentUserId);

      if (ownPending === 0 && ownAttention === 0) {
        triggerHaptic("success");
        toast({
          title: "Sync complete",
          description: `${syncedCount} offline item${syncedCount === 1 ? "" : "s"} synced${skipped > 0 ? ` (${skipped} remained local or required no replay)` : ""}.`,
        });
        void queryClient.invalidateQueries({ queryKey: ["posts"] });
        void queryClient.invalidateQueries({ queryKey: ["profile"] });
        void queryClient.invalidateQueries({ queryKey: ["missions"] });
        void queryClient.invalidateQueries({ queryKey: ["brains"] });
      } else {
        triggerHaptic("warning");
        toast({
          title: "Sync partially complete",
          description: !stored && stillDead.length
            ? "Some items could not be moved to recovery storage and remain pending. Avoid clearing browser data."
            : `${syncedCount} synced; ${ownPending} pending${ownAttention ? `, ${ownAttention} need attention` : ""}.`,
          variant: "destructive",
        });
      }
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [isOnline, currentUserId, toast, queryClient]);

  // Auto-sync when coming back online
  useEffect(() => {
    if (!isOnline || isSyncing || !currentUserId || !env.apiEnabled) return;
    // Held items require manual attention and must not schedule an overflowing
    // browser timeout or be automatically replayed.
    const eligible = actionsForOwner(queue, currentUserId).filter(action => action.nextAttemptAt !== Number.MAX_SAFE_INTEGER);
    if (eligible.length === 0) return;
    const nextAt = Math.min(...eligible.map((action) => action.nextAttemptAt ?? 0));
    const delay = Math.max(0, nextAt - Date.now(), authRetryAt - Date.now());
    const timer = window.setTimeout(() => { void syncNow(); }, delay);
    return () => window.clearTimeout(timer);
  }, [isOnline, isSyncing, queue, currentUserId, authRetryAt, syncNow]);

  const summary = summarizeOwnedQueue(queue, getDeadLetterQueue(), currentUserId);
  return {
    isOnline,
    storageUnavailable,
    pendingCount: summary.pending,
    /** Held and quarantined actions for the current account only. */
    deadLetterCount: summary.attention,
    isSyncing,
    syncNow,
  };
}

/**
 * Replays a single queued action by calling the corresponding API.
 * Returns "synced" on success, "skipped" for actions with no server endpoint.
 * Throws on failure so the caller can retry.
 */
async function replayAction(
  action: QueuedAction,
  token: string | null,
  activeUserId: string,
): Promise<"synced" | "skipped"> {
  // Defense in depth if this function gains another caller; no currently held
  // action is safe to replay merely because a client-side check was bypassed.
  if (requiresManualSyncReview(action)) throw new Error("Offline action requires review");
  switch (action.type) {
    case "create_post": {
      // The queue payload only has { postId } — read the full post from IDB.
      const postId = action.payload?.postId;
      if (typeof postId !== "string" || !postId || postId.length > 120) throw new Error("Offline post requires review");
      // Storage errors and missing rows cannot establish an intentional deletion.
      const post = validateOfflinePostReplay(action, await idb.getStrict<Post>("posts", postId), activeUserId);
      const session = await getAuthSession();
      if (!session?.token || session.uid !== activeUserId) throw new Error("Offline session changed");
      await createPost(
        toCreatePostInput(post),
        session.token,
      );
      return "synced";
    }

    case "post_reaction":
      // Defense in depth if a future caller bypasses the review gate above.
      throw new Error("Reaction requires review");

    case "update_brain": {
      // Payload should be { brain, nodes } matching UpsertBrainInput.
      const brain = action.payload?.brain as Brain | undefined;
      const nodes = action.payload?.nodes as Node[] | undefined;
      if (!brain || !nodes) return "skipped";
      await saveBrain({ brain: { ...brain, is_public: false }, nodes }, token);
      return "synced";
    }

    case "add_comment":
      // Comments have no server endpoint — they're local-only by design.
      // The comment is already saved in IDB; nothing to sync.
      return "skipped";

    case "save_profile":
      // AuthContext sends online profile edits to the Supabase-backed API.
      // This queue has no safe offline profile replay contract (ownership,
      // session generation and conflict/version handling). Do not claim that
      // a skipped profile action reached the cloud or replay it as a stale
      // whole-profile overwrite.
      return "skipped";

    default:
      throw new Error("Offline action requires review");
  }
}
