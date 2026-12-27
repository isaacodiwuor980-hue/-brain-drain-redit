import { formatLocalDate } from "./local-date";
import {
  compareBranchWithMain,
  mergeBranchSnapshots,
  nodeFingerprint,
  type LocalBranchMergeStrategy,
  type MergeConflict,
  type MergeNode,
  type MergePlan,
} from "./brain-branch-merge";
import type { PullRequest } from "./types";
import { cloneStorageSnapshot } from "./storage-snapshot";

export interface LocalBranchMergeOptions {
  strategy?: LocalBranchMergeStrategy;
  /** Remove the source branch and its owned nodes in the same transaction. */
  deleteSource?: boolean;
  /** Record the local merged PullRequest in the same transaction. */
  recordPullRequest?: boolean;
}

export interface LocalBranchMergeResult {
  status: "merged" | "conflicts";
  summary: { added: number; updated: number; unchanged: number; keptFromMain: number };
  conflicts: MergeConflict[];
  strategy: LocalBranchMergeStrategy;
  pullRequest?: PullRequest;
}

const DB_NAME = "brainBuilder";
const DB_VERSION = 22;

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * PREVIEW FIX (home feed blank in iframe / Safari ITP):
 *
 * In sandboxed preview iframes (z.ai embeds preview-*.space-z.ai) and in
 * Safari's third-party tracking protection, merely ACCESSING indexedDB (or
 * opening a database) throws SecurityError. Before this fix, every idb.*
 * call rejected, which killed the feed queryFn BEFORE the network fetch ran
 * (use-social reads the cache first) → the home feed rendered permanently
 * empty in the preview — the #1 reported preview issue.
 *
 * Strategy: IndexedDB is a CACHE here; the cloud API is the source of truth.
 * So on storage-ACCESS errors we degrade gracefully:
 *   - reads  → safe empty defaults ([]) / undefined
 *   - writes → silent no-op (data simply isn't cached locally)
 * and log ONCE per session. Genuine bugs (DataError, version issues) still
 * throw so they surface in testing.
 */
let storageBlockedLogged = false;

function isStorageAccessError(err: unknown): boolean {
  if (err instanceof DOMException) {
    // SecurityError: access blocked (sandboxed iframe, ITP, permissions
    // policy). NotAllowedError: some browsers use this for denied storage.
    // InvalidStateError: the origin is opaque (sandbox without
    // allow-same-origin) — the DB layer is unusable there too.
    return (
      err.name === "SecurityError" ||
      err.name === "NotAllowedError" ||
      err.name === "InvalidStateError"
    );
  }
  // Firefox in blocked contexts: "The operation failed for reasons unrelated
  // to the database itself and not covered by any other error code."
  if (err instanceof DOMException === false && err instanceof Error) {
    return err.name === "UnknownError";
  }
  return false;
}

/**
 * Wrap an IDB operation so storage-ACCESS failures resolve to a safe
 * default instead of rejecting. Non-access errors still reject.
 */
function withStorageFallback<T>(opName: string, op: () => Promise<T>, fallback: T): Promise<T> {
  return op().catch((err) => {
    if (isStorageAccessError(err)) {
      if (!storageBlockedLogged) {
        storageBlockedLogged = true;
        console.warn(
          `[db] Local storage is blocked in this context (${err.name}) — running cloud-first with no offline cache. ` +
            "All data still loads from the API.",
        );
      }
      return fallback;
    }
    throw err;
  });
}

/**
 * Opens (or reuses the cached) IndexedDB connection. Reusing a single
 * connection avoids the overhead of opening a new one for every read/write
 * and prevents transaction churn during bulk operations.
 */
export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  // PREVIEW FIX: accessing `indexedDB` ITSELF throws SecurityError in
  // sandboxed iframes / ITP-blocked contexts — guard the access, not just
  // the request callbacks.
  try {
    if (typeof indexedDB === "undefined") {
      return Promise.reject(new DOMException("indexedDB unavailable", "SecurityError"));
    }
  } catch (err) {
    return Promise.reject(err);
  }

  dbPromise = new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      // Some browsers throw SYNCHRONOUSLY on open() when storage is blocked.
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      dbPromise = null;
      reject(err);
      return;
    }

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;

      // Recover from the browser invalidating the connection (e.g. storage
      // eviction, private mode, devtools deletion).
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        // Another tab/context requested a version upgrade; close gracefully
        // so the upgrade can proceed.
        db.close();
        dbPromise = null;
      };

      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      const oldVersion = event.oldVersion;

      if (oldVersion < 1) {
        if (!db.objectStoreNames.contains("brains")) {
          db.createObjectStore("brains", { keyPath: "id" });
        }

        if (!db.objectStoreNames.contains("nodes")) {
          const nodeStore = db.createObjectStore("nodes", { keyPath: "id" });
          nodeStore.createIndex("brain_id", "brain_id", { unique: false });
        }
      }

      if (oldVersion < 2) {
        if (!db.objectStoreNames.contains("posts")) {
          const postStore = db.createObjectStore("posts", { keyPath: "id" });
          postStore.createIndex("topicId", "topicId", { unique: false });
          postStore.createIndex("userId", "userId", { unique: false });
        }
        if (!db.objectStoreNames.contains("topics")) {
          db.createObjectStore("topics", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("profile")) {
          db.createObjectStore("profile", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("brain_dna")) {
          const dnaStore = db.createObjectStore("brain_dna", { keyPath: "id" });
          dnaStore.createIndex("brainId", "brainId", { unique: true });
        }
      }

      if (oldVersion < 3) {
        if (!db.objectStoreNames.contains("messages")) {
          const messageStore = db.createObjectStore("messages", { keyPath: "id" });
          messageStore.createIndex("conversationId", "conversationId", { unique: false });
        }
        if (!db.objectStoreNames.contains("conversations")) {
          db.createObjectStore("conversations", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("notifications")) {
          db.createObjectStore("notifications", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("comments")) {
          const commentStore = db.createObjectStore("comments", { keyPath: "id" });
          commentStore.createIndex("postId", "postId", { unique: false });
          commentStore.createIndex("parentId", "parentId", { unique: false });
        }
        if (!db.objectStoreNames.contains("communities")) {
          db.createObjectStore("communities", { keyPath: "id" });
        }
      }

      if (oldVersion < 4) {
        if (!db.objectStoreNames.contains("missions")) {
          const missionStore = db.createObjectStore("missions", { keyPath: "id" });
          missionStore.createIndex("status", "status", { unique: false });
          missionStore.createIndex("category", "category", { unique: false });
        }
        if (!db.objectStoreNames.contains("milestones")) {
          const milestoneStore = db.createObjectStore("milestones", { keyPath: "id" });
          milestoneStore.createIndex("missionId", "missionId", { unique: false });
        }
        if (!db.objectStoreNames.contains("reputation")) {
          db.createObjectStore("reputation", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("xp_events")) {
          db.createObjectStore("xp_events", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("checkins")) {
          const checkinStore = db.createObjectStore("checkins", { keyPath: "id" });
          checkinStore.createIndex("circleId", "circleId", { unique: false });
          checkinStore.createIndex("userId", "userId", { unique: false });
        }
        if (!db.objectStoreNames.contains("pathways")) {
          db.createObjectStore("pathways", { keyPath: "id" });
        }
      }

      if (oldVersion < 5) {
        if (!db.objectStoreNames.contains("books")) {
          db.createObjectStore("books", { keyPath: "id" });
        }
      }

      if (oldVersion < 6) {
        if (!db.objectStoreNames.contains("analytics_events")) {
          const analyticsStore = db.createObjectStore("analytics_events", { keyPath: "id" });
          analyticsStore.createIndex("type", "type", { unique: false });
          analyticsStore.createIndex("sessionId", "sessionId", { unique: false });
          analyticsStore.createIndex("createdAt", "createdAt", { unique: false });
          analyticsStore.createIndex("route", "route", { unique: false });
        }
      }

      if (oldVersion < 7) {
        if (!db.objectStoreNames.contains("daily_challenges")) {
          const challengeStore = db.createObjectStore("daily_challenges", { keyPath: "id" });
          challengeStore.createIndex("dateString", "dateString", { unique: false });
          challengeStore.createIndex("category", "category", { unique: false });
        }
        if (!db.objectStoreNames.contains("user_challenge_attempts")) {
          const attemptStore = db.createObjectStore("user_challenge_attempts", { keyPath: "id" });
          attemptStore.createIndex("userId", "userId", { unique: false });
          attemptStore.createIndex("challengeId", "challengeId", { unique: false });
        }
        if (!db.objectStoreNames.contains("leaderboards")) {
          const leaderboardStore = db.createObjectStore("leaderboards", { keyPath: "id" });
          leaderboardStore.createIndex("timeframe", "timeframe", { unique: false });
        }
        if (!db.objectStoreNames.contains("user_achievements")) {
          const achStore = db.createObjectStore("user_achievements", { keyPath: "id" });
          achStore.createIndex("userId", "userId", { unique: false });
          achStore.createIndex("badgeId", "badgeId", { unique: false });
        }
        if (!db.objectStoreNames.contains("realtime_sessions")) {
          const sessionStore = db.createObjectStore("realtime_sessions", { keyPath: "id" });
          sessionStore.createIndex("hostUserId", "hostUserId", { unique: false });
          sessionStore.createIndex("status", "status", { unique: false });
        }
      }
      if (oldVersion < 8) {
        if (!db.objectStoreNames.contains("stories")) {
          const storyStore = db.createObjectStore("stories", { keyPath: "id" });
          storyStore.createIndex("userId", "userId", { unique: false });
          storyStore.createIndex("createdAt", "createdAt", { unique: false });
        }
      }
      // Phase 2-9: New stores for the knowledge network layer.
      // All stores use keyPath "id" and are additive — existing stores
      // and data are untouched. Old records continue rendering because
      // all new fields on existing types are optional with safe defaults.
      if (oldVersion < 9) {
        // Phase 2: Brain contributions (answer branches on question brains)
        if (!db.objectStoreNames.contains("brain_contributions")) {
          db.createObjectStore("brain_contributions", { keyPath: "id" });
        }
        // Phase 4: Bookmark collections.
        // DEPRECATED: nothing reads or writes this store. Collections ship as
        // `boards` + `pins`, and the Saved screen uses `saved_posts` (v22).
        // It is kept to avoid a destructive store-deletion upgrade.
        if (!db.objectStoreNames.contains("bookmark_collections")) {
          db.createObjectStore("bookmark_collections", { keyPath: "id" });
        }
        // Phase 6: Knowledge Artifacts
        if (!db.objectStoreNames.contains("knowledge_artifacts")) {
          db.createObjectStore("knowledge_artifacts", { keyPath: "id" });
        }
        // Phase 6: Decision Trails
        if (!db.objectStoreNames.contains("decision_trails")) {
          db.createObjectStore("decision_trails", { keyPath: "id" });
        }
        // Phase 8: Impact nodes
        if (!db.objectStoreNames.contains("impact_nodes")) {
          db.createObjectStore("impact_nodes", { keyPath: "id" });
        }
        // Phase 8: Transformation milestones
        if (!db.objectStoreNames.contains("transformation_milestones")) {
          db.createObjectStore("transformation_milestones", { keyPath: "id" });
        }
      }
      // v10: connections store for CommunityPage's connectWith function.
      if (oldVersion < 10) {
        if (!db.objectStoreNames.contains("connections")) {
          db.createObjectStore("connections", { keyPath: "id" });
        }
      }
      // v11: Phase 1 Trust Layer. Two new stores — identity_proofs and
      // verification_records. Both are additive; no existing store is
      // touched. Records only exist for users who have opted to verify,
      // so anonymous users see no change.
      if (oldVersion < 11) {
        if (!db.objectStoreNames.contains("identity_proofs")) {
          const proofStore = db.createObjectStore("identity_proofs", {
            keyPath: "id",
          });
          proofStore.createIndex("userId", "userId", { unique: false });
          proofStore.createIndex("status", "status", { unique: false });
          proofStore.createIndex("proofHash", "proofHash", { unique: false });
        }
        if (!db.objectStoreNames.contains("verification_records")) {
          db.createObjectStore("verification_records", { keyPath: "userId" });
        }
      }
      // v12: Phase 1.5 Brain Drain Core. Two new stores — drain_entries
      // (the atomic unit of drained expertise) and brain_wills (the
      // succession rules for each brain). Both additive; existing stores
      // and records are untouched.
      if (oldVersion < 12) {
        if (!db.objectStoreNames.contains("drain_entries")) {
          const drainStore = db.createObjectStore("drain_entries", {
            keyPath: "id",
          });
          drainStore.createIndex("brainId", "brainId", { unique: false });
          drainStore.createIndex("userId", "userId", { unique: false });
          drainStore.createIndex("skill", "skill", { unique: false });
          drainStore.createIndex("createdAt", "createdAt", { unique: false });
          drainStore.createIndex("visibility", "visibility", { unique: false });
        }
        if (!db.objectStoreNames.contains("brain_wills")) {
          db.createObjectStore("brain_wills", { keyPath: "brainId" });
        }
      }
      // v13: Phase B-5 — branches + pull_requests stores for GitHub-style
      // answer branching. Previously use-brain-repo.ts used in-memory mock
      // data; now branches and PRs persist to IDB so answer-branches
      // survive reloads. Additive — no existing store touched.
      if (oldVersion < 13) {
        if (!db.objectStoreNames.contains("branches")) {
          const branchStore = db.createObjectStore("branches", { keyPath: "id" });
          branchStore.createIndex("brain_id", "brain_id", { unique: false });
          branchStore.createIndex("name", "name", { unique: false });
        }
        if (!db.objectStoreNames.contains("pull_requests")) {
          const prStore = db.createObjectStore("pull_requests", { keyPath: "id" });
          prStore.createIndex("brain_id", "brain_id", { unique: false });
          prStore.createIndex("status", "status", { unique: false });
          prStore.createIndex("originPostId", "originPostId", { unique: false });
        }
      }
      // v14: Phase 2 Provenance Ledger. Two new stores — provenance_chain
      // (one row per version per record, chained SHA-256 hashes) and
      // edit_history (denormalised read model for the UI). Both additive;
      // no existing store is touched. Old records simply have no
      // provenance chain yet and render unchanged.
      if (oldVersion < 14) {
        if (!db.objectStoreNames.contains("provenance_chain")) {
          const provStore = db.createObjectStore("provenance_chain", {
            keyPath: "id",
          });
          provStore.createIndex("recordId", "recordId", { unique: false });
          provStore.createIndex("kind", "kind", { unique: false });
          provStore.createIndex("signedAt", "signedAt", { unique: false });
          // Composite lookup by (recordId, version) isn't directly supported
          // by a single IDB index, but the recordId index + in-memory sort
          // is fast enough for the chain sizes we expect (tens of versions
          // per record, not thousands).
        }
        if (!db.objectStoreNames.contains("edit_history")) {
          const histStore = db.createObjectStore("edit_history", {
            keyPath: "id",
          });
          histStore.createIndex("recordId", "recordId", { unique: false });
          histStore.createIndex("kind", "kind", { unique: false });
        }
      }
      // v15: Phase 3 Confidence Scores. One new store — confidence_scores
      // (keyPath: postId, one row per answer). Additive; no existing
      // store touched. Old answers simply have no score yet and render
      // without the confidence badge until they're recomputed.
      if (oldVersion < 15) {
        if (!db.objectStoreNames.contains("confidence_scores")) {
          const scoreStore = db.createObjectStore("confidence_scores", {
            keyPath: "postId",
          });
          scoreStore.createIndex("score", "score", { unique: false });
          scoreStore.createIndex("label", "label", { unique: false });
          scoreStore.createIndex("computedAt", "computedAt", { unique: false });
        }
      }
      // v16: Phase 4 Dispute & Correction Workflow. Two new stores —
      // disputes (one row per dispute, keyPath: id) and moderation_log
      // (append-only audit trail, keyPath: id). Both additive; no
      // existing store touched. Old answers simply have no disputes.
      if (oldVersion < 16) {
        if (!db.objectStoreNames.contains("disputes")) {
          const disputeStore = db.createObjectStore("disputes", { keyPath: "id" });
          disputeStore.createIndex("postId", "postId", { unique: false });
          disputeStore.createIndex("filerId", "filerId", { unique: false });
          disputeStore.createIndex("status", "status", { unique: false });
          disputeStore.createIndex("createdAt", "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("moderation_log")) {
          const logStore = db.createObjectStore("moderation_log", { keyPath: "id" });
          logStore.createIndex("disputeId", "disputeId", { unique: false });
          logStore.createIndex("postId", "postId", { unique: false });
          logStore.createIndex("actorId", "actorId", { unique: false });
          logStore.createIndex("type", "type", { unique: false });
          logStore.createIndex("at", "at", { unique: false });
        }
      }
      // v17: PERF — add an answeredPostId index to the posts store so the
      // confidence-score recompute can query sibling answers directly
      // (O(answers-to-this-question)) instead of loading ALL posts
      // (O(total-posts)) and filtering. Adding an index to an existing
      // store is allowed in a versionchange transaction.
      if (oldVersion < 17) {
        if (db.objectStoreNames.contains("posts")) {
          // In an onupgradeneeded handler, the upgrade transaction is
          // accessible via (event.target as IDBOpenDBRequest).transaction.
          const upgradeTx = (event.target as IDBOpenDBRequest).transaction;
          if (upgradeTx) {
            const postStore = upgradeTx.objectStore("posts");
            if (!postStore.indexNames.contains("answeredPostId")) {
              postStore.createIndex("answeredPostId", "answeredPostId", { unique: false });
            }
          }
        }
      }

      if (oldVersion < 18) {
        // Keep boards and pins local-first in IndexedDB so the home-feed
        // path does not depend on optional cloud services. The "boards" store
        // is keyed by id with an ownerId index; "pins" is keyed by id with
        // boardId and postId indexes for fast local lookups.
        if (!db.objectStoreNames.contains("boards")) {
          const boardStore = db.createObjectStore("boards", { keyPath: "id" });
          boardStore.createIndex("ownerId", "ownerId", { unique: false });
        }
        if (!db.objectStoreNames.contains("pins")) {
          const pinStore = db.createObjectStore("pins", { keyPath: "id" });
          pinStore.createIndex("boardId", "boardId", { unique: false });
          pinStore.createIndex("postId", "postId", { unique: false });
        }
      }

      if (oldVersion < 19) {
        // Part 2 Task 5/8: skills store (private skill library + published skills).
        // Part 2 Task 4: habits store (separate from brain nodes — never overwritten).
        if (!db.objectStoreNames.contains("skills")) {
          const skillStore = db.createObjectStore("skills", { keyPath: "id" });
          // Index on status for "private" vs "published" filtering.
          skillStore.createIndex("status", "status", { unique: false });
          // Index on sourceBrainId for lineage traceability (Task 8).
          skillStore.createIndex("sourceBrainId", "sourceBrainId", { unique: false });
        }
        if (!db.objectStoreNames.contains("habits")) {
          const habitStore = db.createObjectStore("habits", { keyPath: "id" });
          // Index on milestoneId so a milestone can look up its attached habit.
          habitStore.createIndex("milestoneId", "milestoneId", { unique: false });
          // Index on topic for @habit mention scanning.
          habitStore.createIndex("topic", "topic", { unique: false });
        }
      }
      // v20: Room migration Phase 1 (additive schema only). No new stores —
      // `charter`, `visibility`, `role`, and `createdBy` live on the existing
      // `communities` records as optional fields, and `roomId` is an optional
      // alias on `checkins` / `posts` records. Old records simply have these
      // fields undefined and render unchanged. This block is intentionally
      // empty; the version bump exists so future additive stores have a
      // clean upgrade path.
      if (oldVersion < 20) {
        // No store changes in v20 — see comment above.
      }
      // v21: Room migration Phase 7 — the Library. New store for curated,
      // versioned synthesis entries. Indexed by roomId so a Room's Library
      // loads with a single index query. No existing store is renamed,
      // removed, or re-keyed, so all prior records survive the upgrade.
      if (oldVersion < 21) {
        if (!db.objectStoreNames.contains("library_entries")) {
          const libStore = db.createObjectStore("library_entries", { keyPath: "id" });
          libStore.createIndex("roomId", "roomId", { unique: false });
        }
      }
      // v22: Saved posts. One row per (account, post) so the Saved screen can
      // group by save time and filter by type without rewriting the whole
      // profile document. `ownerId` scopes every read; `savedAt` backs the
      // Today / Past Week / Past Month buckets. Purely additive: no existing
      // store is renamed, removed or re-keyed.
      if (oldVersion < 22) {
        if (!db.objectStoreNames.contains("saved_posts")) {
          const savedStore = db.createObjectStore("saved_posts", { keyPath: "id" });
          savedStore.createIndex("ownerId", "ownerId", { unique: false });
          savedStore.createIndex("savedAt", "savedAt", { unique: false });
        }
      }
    };
  });

  // A failed open must not poison the cached connection for the rest of the
  // session. Only clear the same attempt, not a newer connection.
  const attempt = dbPromise;
  void attempt.catch(() => {
    if (dbPromise === attempt) dbPromise = null;
  });
  return attempt;
}

/**
 * Resets the cached connection so the next call to openDB() reopens it.
 * Used after a versionchange/blocked event or when storage is cleared.
 */
export function resetDBConnection() {
  if (dbPromise) {
    dbPromise.then((db) => db.close()).catch(() => {});
  }
  dbPromise = null;
}

type BrainBatchRecord = {
  id: string;
  localOwnerId?: string;
  __cloudMetadataOnly?: boolean;
};

type NodeBatchRecord = {
  id: string;
  brain_id: string;
  localOwnerId?: string;
};

type BrainBatchPrepare<TBrain, TNode> = (
  existing: TBrain | undefined,
  incoming: TBrain,
  nodes: TNode[],
) => TBrain;

const isBatchId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function assertBrainBatchShape<TBrain extends BrainBatchRecord, TNode extends NodeBatchRecord>(
  data: Array<{ brain: TBrain; nodes: TNode[] }>,
  ownerId: string,
): void {
  const brainIds = new Set<string>();
  const nodeIds = new Set<string>();
  for (const item of data) {
    const brain = item?.brain;
    const nodes = item?.nodes;
    if (
      !brain || typeof brain !== "object" || !isBatchId(brain.id) ||
      brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly
    ) {
      throw new Error("Brain ownership could not be verified for this account.");
    }
    if (brainIds.has(brain.id)) throw new Error("Duplicate Brain identifiers in import.");
    brainIds.add(brain.id);
    if (!Array.isArray(nodes)) throw new Error("Invalid brain or node identifiers");
    for (const node of nodes) {
      if (
        !node || typeof node !== "object" || !isBatchId(node.id) ||
        node.brain_id !== brain.id || nodeIds.has(node.id)
      ) {
        throw new Error("Invalid brain or node identifiers");
      }
      nodeIds.add(node.id);
    }
  }
}

/**
 * Commit a group of Brain snapshots in one IndexedDB transaction. The
 * optional prepare callback is synchronous and runs after the same transaction
 * has read the existing rows, so freeze/fingerprint checks cannot race a write.
 */
async function saveBrainDataBatchInternal<
  TBrain extends BrainBatchRecord,
  TNode extends NodeBatchRecord,
>(
  data: Array<{ brain: TBrain; nodes: TNode[] }>,
  ownerId: string,
  prepare?: BrainBatchPrepare<TBrain, TNode>,
): Promise<void> {
  if (!ownerId) throw new Error("Brain ownership could not be verified for this account.");
  if (!Array.isArray(data)) throw new Error("Brain batch data must be an array.");
  if (data.length === 0) return;

  // Clone the complete value before the first await. Validation and the
  // transaction then operate on the same detached snapshot, including nested
  // arrays and records that a caller could otherwise mutate while openDB()
  // is pending.
  const snapshot = cloneStorageSnapshot(data) as Array<{ brain: TBrain; nodes: TNode[] }>;
  assertBrainBatchShape(snapshot, ownerId);

  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["brains", "nodes"], "readwrite");
    const brainStore = tx.objectStore("brains");
    const nodeStore = tx.objectStore("nodes");
    const existingBrains = new Map<string, TBrain>();
    const existingNodes = new Map<string, TNode>();
    let failure: Error | null = null;
    let brainsRead = false;
    let nodesRead = false;
    let writeStarted = false;

    const abortWith = (error: unknown) => {
      if (failure) return;
      failure = error instanceof Error ? error : new Error("Could not save Brain batch.");
      try { tx.abort(); } catch { /* transaction may already be inactive */ }
    };

    const maybeWrite = () => {
      if (failure || !brainsRead || !nodesRead || writeStarted) return;
      writeStarted = true;
      try {
        // Check every existing row before preparing or writing any row.
        for (const item of snapshot) {
          const previous = existingBrains.get(item.brain.id);
          if (previous && (previous.localOwnerId !== ownerId || previous.__cloudMetadataOnly)) {
            throw new Error("Brain belongs to another or unverified account.");
          }
          for (const node of item.nodes) {
            const previousNode = existingNodes.get(node.id);
            if (previousNode && (previousNode.brain_id !== item.brain.id || previousNode.localOwnerId !== ownerId)) {
              throw new Error("Local node ownership conflict");
            }
          }
        }

        // A prepare callback can return a new record. Clone once more after
        // the callback so neither it nor its caller retains a writable alias
        // into the transaction, then revalidate the exact rows to be written.
        const prepared = cloneStorageSnapshot(
          snapshot.map((item) => {
            const nextBrain = prepare
              ? prepare(existingBrains.get(item.brain.id), item.brain, item.nodes)
              : item.brain;
            if (
              !nextBrain || nextBrain.id !== item.brain.id ||
              nextBrain.localOwnerId !== ownerId || nextBrain.__cloudMetadataOnly
            ) {
              throw new Error("Brain ownership could not be verified for this account.");
            }
            return { brain: nextBrain, nodes: item.nodes };
          }),
        ) as Array<{ brain: TBrain; nodes: TNode[] }>;
        assertBrainBatchShape(prepared, ownerId);

        for (const item of prepared) {
          brainStore.put(item.brain);
          for (const node of item.nodes) nodeStore.put({ ...node, localOwnerId: ownerId });
        }
      } catch (error) {
        abortWith(error);
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failure ?? tx.error ?? new Error("Could not save Brain batch."));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Brain batch save was aborted."));

    try {
      const brainRequest = brainStore.getAll();
      brainRequest.onerror = () => abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      brainRequest.onsuccess = () => {
        for (const brain of brainRequest.result as TBrain[]) existingBrains.set(brain.id, brain);
        brainsRead = true;
        maybeWrite();
      };
      const nodeRequest = nodeStore.getAll();
      nodeRequest.onerror = () => abortWith(nodeRequest.error ?? new Error("Could not verify node ownership."));
      nodeRequest.onsuccess = () => {
        for (const node of nodeRequest.result as TNode[]) existingNodes.set(node.id, node);
        nodesRead = true;
        maybeWrite();
      };
    } catch (error) {
      abortWith(error);
    }
  });
}

export const idb = {
  /**
   * Read only local brains owned by the requested account and their nodes.
   * Legacy unowned rows and cloud metadata stubs remain preserved but are
   * never included in an account export.
   */
  async readBrainExportSnapshot<
    TBrain extends {
      id: string;
      title?: string;
      localOwnerId?: string;
      __cloudMetadataOnly?: boolean;
      isDevelopmentSample?: boolean;
    },
    TNode extends { brain_id: string; localOwnerId?: string },
  >(ownerId: string, brainId?: string): Promise<{ brains: TBrain[]; nodes: TNode[] }> {
    if (!ownerId) throw new Error("An account owner is required for brain export.");
    if (brainId !== undefined && (typeof brainId !== "string" || !brainId))
      throw new Error("Invalid brain ID");
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "nodes"], "readonly");
      const brainRequest = tx.objectStore("brains").getAll();
      const nodeRequest = tx.objectStore("nodes").getAll();
      let allBrains: TBrain[] = [];
      let allNodes: TNode[] = [];
      brainRequest.onsuccess = () => {
        allBrains = brainRequest.result as TBrain[];
      };
      nodeRequest.onsuccess = () => {
        allNodes = nodeRequest.result as TNode[];
      };
      tx.oncomplete = () => {
        const legacySampleTitles = new Set([
          "Solar Panel Installation Expert",
          "Medical Triage - Fever Pathway",
        ]);
        const owned = allBrains.filter(
          (brain) =>
            brain.localOwnerId === ownerId &&
            !brain.__cloudMetadataOnly &&
            brain.isDevelopmentSample !== true &&
            !legacySampleTitles.has(brain.title ?? ""),
        );
        const selected =
          brainId === undefined ? owned : owned.filter((brain) => brain.id === brainId);
        if (brainId !== undefined && selected.length !== 1) {
          reject(new Error("Complete local brain data is unavailable for this account."));
          return;
        }
        const selectedIds = new Set(selected.map((brain) => brain.id));
        const selectedNodes = allNodes.filter(
          (node) => selectedIds.has(node.brain_id) && node.localOwnerId === ownerId,
        );
        resolve({ brains: selected, nodes: selectedNodes });
      };
      tx.onerror = () => reject(tx.error ?? new Error("Local export read failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local export read aborted"));
    });
  },

  /**
   * Persist a brain and its nodes as one owner-checked transaction.
   * The owner must be the UUID from the verified current Supabase Auth
   * session; callers must not accept it from user input. Cloud stubs and
   * legacy unowned rows cannot be silently claimed or overwritten.
   */
  async saveBrainWithNodes<
    TBrain extends BrainBatchRecord,
    TNode extends NodeBatchRecord,
  >(
    brain: TBrain,
    nodes: TNode[],
    ownerId: string,
    prepare?: BrainBatchPrepare<TBrain, TNode>,
  ): Promise<void> {
    return saveBrainDataBatchInternal([{ brain, nodes }], ownerId, prepare);
  },

  /** Save several Brain snapshots as one atomic, owner-checked transaction. */
  async saveBrainDataBatch<
    TBrain extends BrainBatchRecord,
    TNode extends NodeBatchRecord,
  >(
    data: Array<{ brain: TBrain; nodes: TNode[] }>,
    ownerId: string,
    prepare?: BrainBatchPrepare<TBrain, TNode>,
  ): Promise<void> {
    return saveBrainDataBatchInternal(data, ownerId, prepare);
  },

  /**
   * Update one existing device-local Brain while holding the ownership check
   * in the same readwrite transaction as the write. Cloud stubs, legacy rows,
   * missing rows and another account's rows are never replaced or claimed.
   */
  async updateOwnedBrain<
    T extends {
      id: string;
      title?: string;
      localOwnerId?: string;
      __cloudMetadataOnly?: boolean;
    },
  >(
    brainId: string,
    ownerId: string,
    update: (current: T) => T,
  ): Promise<T> {
    if (!brainId || !ownerId || typeof update !== "function") {
      throw new Error("Brain, owner and update are required.");
    }
    const db = await openDB();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction("brains", "readwrite");
      const brainStore = tx.objectStore("brains");
      let failure: Error | null = null;
      let updatedBrain: T | undefined;
      const abortWith = (reason: unknown) => {
        if (failure) return;
        failure = reason instanceof Error ? reason : new Error("Could not update brain.");
        try { tx.abort(); } catch { /* transaction may already be inactive */ }
      };
      tx.oncomplete = () => {
        if (updatedBrain) resolve(updatedBrain);
        else reject(failure ?? new Error("Brain update did not complete."));
      };
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Could not update brain."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Brain update was aborted."));
      const request = brainStore.get(brainId);
      request.onerror = () => abortWith(request.error ?? new Error("Could not verify brain ownership."));
      request.onsuccess = () => {
        const current = request.result as T | undefined;
        if (
          !current || current.id !== brainId || typeof current.title !== "string" ||
          current.localOwnerId !== ownerId || current.__cloudMetadataOnly
        ) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        try {
          const updated = update(current);
          if (
            !updated || updated.id !== brainId || typeof updated.title !== "string" ||
            updated.localOwnerId !== ownerId || updated.__cloudMetadataOnly
          ) {
            abortWith(new Error("Brain ownership could not be preserved."));
            return;
          }
          updatedBrain = updated;
          brainStore.put(updated);
        } catch (error) {
          abortWith(error);
        }
      };
    });
  },

  /**
   * Update branch metadata only when both the Brain owner and branch identity
   * can be verified in the same readwrite transaction. This is used for small
   * metadata edits such as tags; node snapshots have their own transactional API.
   */
  async updateOwnedBrainBranch<
    TBranch extends { id: string; brain_id: string; localOwnerId?: string },
  >(
    brainId: string,
    branchId: string,
    ownerId: string,
    update: (current: TBranch) => TBranch,
  ): Promise<TBranch> {
    if (!brainId || !branchId || !ownerId || typeof update !== "function") {
      throw new Error("Brain, branch, owner and update are required.");
    }
    const db = await openDB();
    return new Promise<TBranch>((resolve, reject) => {
      const tx = db.transaction(["brains", "branches"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      let brain: { localOwnerId?: string; __cloudMetadataOnly?: boolean } | undefined;
      let branch: TBranch | undefined;
      let updated: TBranch | undefined;
      let brainChecked = false;
      let branchChecked = false;
      let failure: Error | null = null;
      const abortWith = (reason: unknown) => {
        if (failure) return;
        failure = reason instanceof Error ? reason : new Error("Could not update Brain branch.");
        try { tx.abort(); } catch { /* transaction may already be inactive */ }
      };
      const maybeWrite = () => {
        if (failure || updated || !brainChecked || !branchChecked) return;
        if (!brain || brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        if (!branch || branch.id !== branchId || branch.brain_id !== brainId) {
          abortWith(new Error("Branch does not belong to this Brain."));
          return;
        }
        if (branch.localOwnerId !== undefined && branch.localOwnerId !== ownerId) {
          abortWith(new Error("Branch belongs to another or unverified account."));
          return;
        }
        try {
          const next = update(branch);
          if (
            !next || next.id !== branchId || next.brain_id !== brainId ||
            next.localOwnerId !== branch.localOwnerId
          ) {
            abortWith(new Error("Branch identity or ownership could not be preserved."));
            return;
          }
          updated = next;
          branchStore.put(next);
        } catch (error) {
          abortWith(error);
        }
      };
      const brainRequest = brainStore.get(brainId);
      brainRequest.onerror = () => abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      brainRequest.onsuccess = () => {
        brain = brainRequest.result as typeof brain;
        brainChecked = true;
        maybeWrite();
      };
      const branchRequest = branchStore.get(branchId);
      branchRequest.onerror = () => abortWith(branchRequest.error ?? new Error("Could not verify branch ownership."));
      branchRequest.onsuccess = () => {
        branch = branchRequest.result as TBranch | undefined;
        branchChecked = true;
        maybeWrite();
      };
      tx.oncomplete = () => {
        if (updated) resolve(updated);
        else reject(failure ?? new Error("Brain branch update did not complete."));
      };
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Could not update Brain branch."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Brain branch update was aborted."));
    });
  },

  /** Delete a brain and its nodes only when the active account owns it. */
  async deleteBrainWithNodes(brainId: string, ownerId: string): Promise<void> {
    if (!brainId || !ownerId) throw new Error("Brain and account IDs are required.");
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["brains", "nodes", "branches", "pull_requests"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const nodeStore = tx.objectStore("nodes");
      const branchStore = tx.objectStore("branches");
      const prStore = tx.objectStore("pull_requests");
      let failure: Error | null = null;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Could not delete brain."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Brain deletion was aborted."));
      const request = brainStore.get(brainId);
      request.onerror = () =>
        abortWith(request.error ?? new Error("Could not verify brain ownership."));
      request.onsuccess = () => {
        const brain = request.result as
          { localOwnerId?: string; __cloudMetadataOnly?: boolean } | undefined;
        if (!brain || brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          abortWith(new Error("Brain not found for the active account."));
          return;
        }
        brainStore.delete(brainId);
        const cursor = nodeStore.index("brain_id").openCursor(brainId);
        cursor.onerror = () =>
          abortWith(cursor.error ?? new Error("Could not delete brain nodes."));
        cursor.onsuccess = () => {
          if (cursor.result) {
            const node = cursor.result.value as { localOwnerId?: string };
            if (node.localOwnerId === ownerId) cursor.result.delete();
            cursor.result.continue();
          }
        };
        const branchCursor = branchStore.index("brain_id").openCursor(brainId);
        branchCursor.onerror = () => abortWith(branchCursor.error ?? new Error("Could not delete brain branches."));
        branchCursor.onsuccess = () => {
          if (branchCursor.result) {
            branchCursor.result.delete();
            branchCursor.result.continue();
          }
        };
        const prCursor = prStore.index("brain_id").openCursor(brainId);
        prCursor.onerror = () => abortWith(prCursor.error ?? new Error("Could not delete brain pull requests."));
        prCursor.onsuccess = () => {
          if (prCursor.result) {
            prCursor.result.delete();
            prCursor.result.continue();
          }
        };
      };
    });
  },

  /** Cache previously unseen cloud records without replacing local edits.
   * The existence check and insert share a transaction with competing writes. */
  async cacheNewBrains<T extends { id: string }>(brains: T[]): Promise<void> {
    if (brains.length === 0) return;
    await withStorageFallback(
      "cacheNewBrains",
      async () => {
        const db = await openDB();
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction("brains", "readwrite");
          const store = tx.objectStore("brains");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("Cloud cache transaction aborted"));
          for (const brain of new Map(brains.map((item) => [item.id, item])).values()) {
            const request = store.get(brain.id);
            request.onsuccess = () => {
              if (request.result === undefined) store.add({ ...brain, __cloudMetadataOnly: true });
            };
          }
        });
      },
      undefined,
    );
  },

  /** Hydrate only an unchanged metadata-only stub, never a concurrent local edit.
   * Adding nodes (rather than upserting) prevents collisions with other brains. */
  async hydrateCloudBrain(
    expected: { id: string; __cloudMetadataOnly?: boolean },
    brain: { id: string },
    nodes: Array<{ id: string; brain_id: string }>,
  ): Promise<boolean> {
    if (brain.id !== expected.id || nodes.some((node) => node.brain_id !== brain.id)) {
      throw new Error("Cloud brain data does not match the requested brain.");
    }
    const db = await openDB();
    return new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(["brains", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const nodeStore = tx.objectStore("nodes");
      let hydrated = false;
      tx.oncomplete = () => resolve(hydrated);
      tx.onerror = () => reject(tx.error ?? new Error("Could not cache cloud brain."));
      tx.onabort = () => reject(tx.error ?? new Error("Cloud brain cache was aborted."));
      const current = brainStore.get(expected.id);
      current.onsuccess = () => {
        if (
          !current.result?.__cloudMetadataOnly ||
          JSON.stringify(current.result) !== JSON.stringify(expected)
        )
          return;
        const count = nodeStore.index("brain_id").count(expected.id);
        count.onsuccess = () => {
          if (count.result !== 0) return;
          const localBrain = { ...brain } as typeof brain & { __cloudMetadataOnly?: boolean };
          delete localBrain.__cloudMetadataOnly;
          brainStore.put(localBrain);
          for (const node of nodes) nodeStore.add(node);
          hydrated = true;
        };
      };
    });
  },

  async get<T>(storeName: string, key: string): Promise<T | undefined> {
    return withStorageFallback(
      `get(${storeName})`,
      async () => {
        const db = await openDB();
        return new Promise<T | undefined>((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const store = tx.objectStore(storeName);
          const request = store.get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      },
      undefined,
    );
  },

  /** A missing record is undefined; storage errors are never converted to absence. */
  async getStrict<T>(storeName: string, key: string): Promise<T | undefined> {
    const db = await openDB();
    return new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).get(key);
      let result: T | undefined;
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error ?? new Error("Local read failed"));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error("Local read failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local read aborted"));
    });
  },

  /** Read local export data without converting storage failures into empty lists. */
  async getAllStrict<T>(storeName: string): Promise<T[]> {
    const db = await openDB();
    return new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAll();
      let result: T[];
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error ?? new Error("Local read failed"));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error("Local read failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local read aborted"));
    });
  },

  /**
   * Read a private, device-local Brain branch as one consistent snapshot.
   * Legacy untagged nodes belong only to the selected default branch.
   */
  async readLocalBrainBranchSnapshot<
    TBrain extends {
      id: string;
      localOwnerId?: string;
      __cloudMetadataOnly?: boolean;
      root_node_id?: string | null;
    },
    TBranch extends {
      id: string;
      brain_id: string;
      name: string;
      isMain?: boolean;
      root_node_id?: string | null;
    },
    TNode extends {
      id: string;
      brain_id: string;
      branch_id?: string;
      localOwnerId?: string;
      node_type?: string;
    },
  >(
    brainId: string,
    branchId: string,
    ownerId: string,
  ): Promise<{ brain: TBrain; branch: TBranch; nodes: TNode[]; rootNodeId: string | null }> {
    if (!brainId || !branchId || !ownerId)
      throw new Error("Brain, branch and account are required.");
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readonly");
      const brainRequest = tx.objectStore("brains").get(brainId);
      const branchRequest = tx.objectStore("branches").get(branchId);
      const nodesRequest = tx.objectStore("nodes").index("brain_id").getAll(brainId);
      let brain: TBrain | undefined;
      let branch: TBranch | undefined;
      let allNodes: TNode[] | undefined;
      let failure: Error | null = null;
      let output:
        { brain: TBrain; branch: TBranch; nodes: TNode[]; rootNodeId: string | null } | undefined;
      const fail = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const build = () => {
        const currentBrain = brain;
        const currentBranch = branch;
        const currentNodes = allNodes;
        if (failure || !currentBrain || !currentBranch || !currentNodes) return;
        if (currentBrain.localOwnerId !== ownerId || currentBrain.__cloudMetadataOnly) {
          fail(new Error("Brain belongs to another or unverified account."));
          return;
        }
        if (currentBranch.brain_id !== brainId) {
          fail(new Error("Branch does not belong to this Brain."));
          return;
        }
        const isDefault = currentBranch.isMain === true;
        const scoped = currentNodes.filter((node) =>
          node.localOwnerId === ownerId &&
          (node.branch_id === branchId ||
            node.branch_id === currentBranch.name ||
            (isDefault && !node.branch_id))
        );
        const rootNodeId = currentBranch.root_node_id ??
          (isDefault ? currentBrain.root_node_id : null) ??
          scoped.find((node) => node.node_type === "question")?.id ??
          scoped[0]?.id ??
          null;
        output = { brain: currentBrain, branch: currentBranch, nodes: scoped, rootNodeId };
      };
      brainRequest.onsuccess = () => {
        brain = brainRequest.result as TBrain | undefined;
        build();
      };
      branchRequest.onsuccess = () => {
        branch = branchRequest.result as TBranch | undefined;
        build();
      };
      nodesRequest.onsuccess = () => {
        allNodes = nodesRequest.result as TNode[];
        build();
      };
      brainRequest.onerror = () =>
        fail(brainRequest.error ?? new Error("Could not read Brain ownership."));
      branchRequest.onerror = () =>
        fail(branchRequest.error ?? new Error("Could not read Brain branch."));
      nodesRequest.onerror = () =>
        fail(nodesRequest.error ?? new Error("Could not read Brain branch nodes."));
      tx.oncomplete = () => {
        if (!output) {
          reject(failure ?? new Error("Brain branch snapshot was incomplete."));
          return;
        }
        resolve(output);
      };
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not read Brain branch snapshot."));
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error("Brain branch snapshot was aborted."));
    });
  },

  /**
   * Replace one local branch snapshot atomically. Nodes outside the selected
   * branch are never deleted or overwritten; IDs that collide with another
   * branch are rejected. The Brain owner is checked inside the transaction.
   */
  async saveLocalBrainBranchSnapshot<
    TBrain extends {
      id: string;
      localOwnerId?: string;
      __cloudMetadataOnly?: boolean;
      root_node_id?: string | null;
    },
    TBranch extends {
      id: string;
      brain_id: string;
      name: string;
      isMain?: boolean;
      root_node_id?: string | null;
    },
    TNode extends { id: string; brain_id: string; branch_id?: string; localOwnerId?: string },
  >(
    brainId: string,
    branchId: string,
    ownerId: string,
    nodes: TNode[],
    rootNodeId: string | null,
    prepare?: (existing: TBrain, nodes: TNode[], rootNodeId: string | null) => TBrain,
  ): Promise<void> {
    if (!brainId || !branchId || !ownerId || !Array.isArray(nodes)) {
      throw new Error("Brain branch save input is invalid.");
    }
    // Detach nested node data before openDB() yields. The optional prepare
    // hook runs later in the same transaction and can enforce policy against
    // the current Brain without a stale pre-read.
    const snapshotNodes = cloneStorageSnapshot(nodes) as TNode[];
    if (
      snapshotNodes.some(
        (node) =>
          !node?.id ||
          node.brain_id !== brainId ||
          (node.localOwnerId !== undefined && node.localOwnerId !== ownerId),
      ) ||
      new Set(snapshotNodes.map((node) => node.id)).size !== snapshotNodes.length ||
      (rootNodeId !== null && !snapshotNodes.some((node) => node.id === rootNodeId))
    ) {
      throw new Error("Brain branch contains invalid node or root references.");
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const nodeStore = tx.objectStore("nodes");
      const brainRequest = brainStore.get(brainId);
      const branchRequest = branchStore.get(branchId);
      const nodesRequest = nodeStore.index("brain_id").getAll(brainId);
      let brain: TBrain | undefined;
      let branch: TBranch | undefined;
      let allNodes: TNode[] | undefined;
      let brainDone = false;
      let branchDone = false;
      let nodesDone = false;
      let failure: Error | null = null;
      let saved = false;
      const fail = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const write = () => {
        if (failure || saved || !brainDone || !branchDone || !nodesDone) return;
        const currentBrain = brain;
        const currentBranch = branch;
        const currentNodes = allNodes;
        if (!currentBrain || !currentBranch || !currentNodes) {
          fail(new Error(!currentBrain ? "Brain not found." : "Branch not found in this Brain."));
          return;
        }
        if (currentBrain.localOwnerId !== ownerId || currentBrain.__cloudMetadataOnly) {
          fail(new Error("Brain belongs to another or unverified account."));
          return;
        }
        if (currentBranch.brain_id !== brainId) {
          fail(new Error("Branch does not belong to this Brain."));
          return;
        }
        if ((currentBrain as { releaseImmutability?: boolean }).releaseImmutability) {
          // Same words as FROZEN_MESSAGE in brain-freeze.ts, which imports this module.
          fail(new Error("This Brain is released and frozen on this device (Release Immutability). Turn the setting off in Brain Settings to edit it."));
          return;
        }
        try {
          let preparedBrain = currentBrain;
          if (prepare) {
            // Policy gets a separate clone; it cannot mutate the snapshot
            // that will actually be persisted below.
            const policyNodes = cloneStorageSnapshot(snapshotNodes);
            preparedBrain = cloneStorageSnapshot(prepare(currentBrain, policyNodes, rootNodeId));
          }
          if (
            !preparedBrain || preparedBrain.id !== brainId ||
            preparedBrain.localOwnerId !== ownerId || preparedBrain.__cloudMetadataOnly
          ) {
            fail(new Error("Brain ownership could not be preserved."));
            return;
          }

          const isDefault = currentBranch.isMain === true;
          const belongsToBranch = (node: TNode) =>
            node.localOwnerId === ownerId &&
            (node.branch_id === branchId ||
              node.branch_id === currentBranch.name ||
              (isDefault && !node.branch_id));
          const current = currentNodes.filter((node) => belongsToBranch(node));
          const currentIds = new Set(current.map((node) => node.id));
          for (const node of snapshotNodes) {
            const collision = currentNodes.find((existing) => existing.id === node.id);
            if (collision && !currentIds.has(collision.id)) {
              fail(new Error("A node ID already belongs to a different local branch."));
              return;
            }
          }
          for (const node of current) nodeStore.delete(node.id);
          for (const node of snapshotNodes) {
            nodeStore.put({ ...node, localOwnerId: ownerId, branch_id: branchId });
          }
          const updatedBranch = { ...currentBranch, root_node_id: rootNodeId };
          branchStore.put(updatedBranch);
          if (isDefault) {
            brainStore.put({ ...preparedBrain, root_node_id: rootNodeId });
          } else if (preparedBrain !== currentBrain) {
            brainStore.put(preparedBrain);
          }
          saved = true;
        } catch (error) {
          fail(error instanceof Error ? error : new Error("Could not save Brain branch."));
        }
      };
      brainRequest.onsuccess = () => { brain = brainRequest.result as TBrain | undefined; brainDone = true; write(); };
      branchRequest.onsuccess = () => { branch = branchRequest.result as TBranch | undefined; branchDone = true; write(); };
      nodesRequest.onsuccess = () => { allNodes = nodesRequest.result as TNode[]; nodesDone = true; write(); };
      brainRequest.onerror = () => fail(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      branchRequest.onerror = () => fail(branchRequest.error ?? new Error("Could not verify branch ownership."));
      nodesRequest.onerror = () => fail(nodesRequest.error ?? new Error("Could not read existing Brain nodes."));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Could not save Brain branch."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Brain branch save was aborted."));
    });
  },

  /**
   * Atomically return or seed the one default local branch for a Brain.
   * Concurrent tabs serialize on the same IndexedDB read-write transaction,
   * preventing duplicate "main" branches during first open.
   */
  async ensureLocalBrainDefaultBranch<
    TBrain extends {
      id: string;
      localOwnerId?: string;
      __cloudMetadataOnly?: boolean;
      root_node_id?: string | null;
    },
    TBranch extends {
      id: string;
      brain_id: string;
      name: string;
      created_at: number;
      isMain?: boolean;
      root_node_id?: string | null;
    },
  >(brainId: string, ownerId: string, draft: TBranch): Promise<TBranch> {
    if (
      !brainId ||
      !ownerId ||
      !draft.id ||
      draft.brain_id !== brainId ||
      draft.name.trim().toLowerCase() !== "main"
    ) {
      throw new Error("A valid Brain owner and main-branch seed are required.");
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const brainRequest = brainStore.get(brainId);
      const branchesRequest = branchStore.index("brain_id").getAll(brainId);
      let brain: TBrain | undefined;
      let branches: TBranch[] | undefined;
      let output: TBranch | undefined;
      let failure: Error | null = null;
      let applied = false;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const apply = () => {
        if (failure || applied || !brain || !branches) return;
        applied = true;
        if (brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        const defaults = branches.filter((item) => item.isMain === true);
        if (defaults.length > 1) {
          abortWith(
            new Error(
              "This Brain has multiple default local branches; resolve the duplicate branch metadata before editing.",
            ),
          );
          return;
        }
        if (defaults.length === 1) {
          output = defaults[0];
          return;
        }
        const namedMain = branches.filter((item) => item.name.trim().toLowerCase() === "main");
        if (namedMain.length > 1) {
          abortWith(
            new Error(
              "This Brain has duplicate main branches; resolve the duplicate branch metadata before editing.",
            ),
          );
          return;
        }
        if (namedMain.length === 1) {
          const selected = {
            ...namedMain[0],
            name: "main",
            isMain: true,
            root_node_id: namedMain[0].root_node_id ?? brain.root_node_id ?? null,
          };
          branchStore.put(selected);
          output = selected;
          return;
        }
        if (branches.length > 0) {
          abortWith(
            new Error(
              "No default local branch is configured. Choose a default branch before editing.",
            ),
          );
          return;
        }
        const created = {
          ...draft,
          name: "main",
          isMain: true,
          root_node_id: brain.root_node_id ?? null,
        };
        branchStore.add(created);
        output = created;
      };
      brainRequest.onsuccess = () => {
        brain = brainRequest.result as TBrain | undefined;
        apply();
      };
      branchesRequest.onsuccess = () => {
        branches = branchesRequest.result as TBranch[];
        apply();
      };
      brainRequest.onerror = () =>
        abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      branchesRequest.onerror = () =>
        abortWith(branchesRequest.error ?? new Error("Could not load Brain branches."));
      tx.oncomplete = () => {
        if (!output) {
          reject(
            failure ?? new Error("Default local branch transaction completed without a result."),
          );
          return;
        }
        resolve(output);
      };
      tx.onerror = () =>
        reject(
          failure ?? tx.error ?? new Error("Could not ensure the default local Brain branch."),
        );
      tx.onabort = () =>
        reject(failure ?? new Error("Default local branch transaction was aborted."));
    });
  },

  /**
   * Fork the selected Brain's default branch and persist the branch plus node
   * snapshot in one IndexedDB transaction. Reads are performed inside the
   * same read-write transaction so a concurrent local write cannot slip
   * between snapshot creation and persistence.
   */
  async forkLocalBrainBranch<
    TBranch extends {
      id: string;
      brain_id: string;
      name: string;
      created_at: number;
      isMain?: boolean;
      root_node_id?: string | null;
    },
    TNode extends {
      id: string;
      brain_id: string;
      branch_id?: string;
      localOwnerId?: string;
      node_type?: string;
      forked_from_node_id?: string;
      if_true_node_id?: string | null;
      if_false_node_id?: string | null;
    },
  >(
    draft: TBranch,
    ownerId: string,
  ): Promise<{ branch: TBranch & { parent_branch_id?: string }; copiedNodeCount: number }> {
    const name = draft.name.trim();
    if (!draft.id || !draft.brain_id || !name || name.length > 80 || !ownerId) {
      throw new Error("Brain branch or owner is invalid.");
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchesStore = tx.objectStore("branches");
      const nodesStore = tx.objectStore("nodes");
      let failure: Error | null = null;
      let brainReady = false;
      let brainRecord:
        | {
            id: string;
            localOwnerId?: string;
            __cloudMetadataOnly?: boolean;
            root_node_id?: string | null;
          }
        | undefined;
      let branches: Array<{ id: string; brain_id: string; name: string; isMain?: boolean }> = [];
      let sourceNodes: TNode[] = [];
      let branchesReady = false;
      let nodesReady = false;
      let started = false;
      let output:
        { branch: TBranch & { parent_branch_id?: string }; copiedNodeCount: number } | undefined;

      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const maybeFork = () => {
        if (failure || started || !brainReady || !branchesReady || !nodesReady) return;
        started = true;
        if (
          !brainRecord ||
          brainRecord.localOwnerId !== ownerId ||
          brainRecord.__cloudMetadataOnly
        ) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        const sameBrain = branches.filter((item) => item.brain_id === draft.brain_id);
        if (branches.some((item) => item.id === draft.id)) {
          abortWith(new Error("A branch with that identifier already exists."));
          return;
        }
        if (sameBrain.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
          abortWith(new Error("A branch with that name already exists in this Brain."));
          return;
        }
        const base =
          sameBrain.find((item) => item.isMain === true) ??
          sameBrain.find((item) => item.name === "main");
        if (sameBrain.length > 0 && !base) {
          abortWith(new Error("This Brain has no default branch to fork."));
          return;
        }

        const baseNodes = sourceNodes.filter(
          (node) =>
            node.localOwnerId === ownerId &&
            (base
              ? node.branch_id === base.id ||
                node.branch_id === base.name ||
                (!node.branch_id && base.isMain === true)
              : !node.branch_id || node.branch_id === "main"),
        );
        const idMap = new Map<string, string>();
        for (const node of baseNodes) idMap.set(node.id, crypto.randomUUID());

        const forkedNodes = baseNodes.map((node) => ({
          ...node,
          id: idMap.get(node.id)!,
          branch_id: draft.id,
          forked_from_node_id: node.id,
          if_true_node_id: node.if_true_node_id ? (idMap.get(node.if_true_node_id) ?? null) : null,
          if_false_node_id: node.if_false_node_id
            ? (idMap.get(node.if_false_node_id) ?? null)
            : null,
        }));
        const requestedRootId = draft.root_node_id ?? (base ? brainRecord.root_node_id : null);
        const mappedRootId = requestedRootId ? idMap.get(requestedRootId) : undefined;
        const fallbackRootId =
          forkedNodes.find((node) => node.node_type === "question")?.id ??
          forkedNodes[0]?.id ??
          null;
        const baseline: Record<string, string> = {};
        for (const node of baseNodes) {
          const copyId = idMap.get(node.id);
          if (copyId) baseline[copyId] = nodeFingerprint(node);
        }
        const createdBranch = {
          ...draft,
          name,
          root_node_id: mappedRootId ?? fallbackRootId,
          baseline_node_fingerprints: baseline,
          ...(base ? { parent_branch_id: base.id } : {}),
        };
        try {
          branchesStore.add(createdBranch);
          for (const node of forkedNodes) nodesStore.add(node);
          output = { branch: createdBranch, copiedNodeCount: forkedNodes.length };
        } catch (error) {
          abortWith(error instanceof Error ? error : new Error("Could not persist Brain branch."));
        }
      };

      tx.oncomplete = () => {
        if (!output) {
          reject(new Error("Brain branch transaction completed without a result."));
          return;
        }
        resolve(output);
      };
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not fork local Brain branch."));
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error("Local Brain branch fork was aborted."));

      const brainRequest = brainStore.get(draft.brain_id);
      brainRequest.onerror = () =>
        abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      brainRequest.onsuccess = () => {
        brainRecord = brainRequest.result as typeof brainRecord;
        brainReady = true;
        maybeFork();
      };

      const allBranches = branchesStore.getAll();
      allBranches.onerror = () =>
        abortWith(allBranches.error ?? new Error("Could not load Brain branches."));
      allBranches.onsuccess = () => {
        branches = allBranches.result as typeof branches;
        branchesReady = true;
        maybeFork();
      };

      const allNodes = nodesStore.index("brain_id").getAll(draft.brain_id);
      allNodes.onerror = () =>
        abortWith(allNodes.error ?? new Error("Could not load Brain nodes."));
      allNodes.onsuccess = () => {
        sourceNodes = allNodes.result as TNode[];
        nodesReady = true;
        maybeFork();
      };
    });
  },

  /**
   * What merging this branch into main would change, without writing anything.
   * Read-only, owner-scoped, and deliberately unable to claim deletions: a node
   * the branch dropped cannot be told apart from one main gained after the fork.
   */
  async compareLocalBrainBranches(
    brainId: string,
    sourceBranchId: string,
    ownerId: string,
  ): Promise<{ added: string[]; changed: string[]; onlyOnTarget: string[] }> {
    if (!brainId || !sourceBranchId || !ownerId) {
      throw new Error("Brain, branch and owner IDs are required.");
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readonly");
      let brain: { localOwnerId?: string; __cloudMetadataOnly?: boolean } | undefined;
      let branches:
        Array<{ id: string; brain_id: string; name: string; isMain?: boolean }> | undefined;
      let allNodes:
        | Array<{
            id: string;
            branch_id?: string;
            localOwnerId?: string;
            forked_from_node_id?: string;
          }>
        | undefined;
      let done = false;

      const settle = () => {
        if (done || !brain || !branches || !allNodes) return;
        done = true;
        const loadedNodes = allNodes;
        if (brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          reject(new Error("Brain belongs to another or unverified account."));
          return;
        }
        const sameBrain = branches.filter((branch) => branch.brain_id === brainId);
        const source = sameBrain.find((branch) => branch.id === sourceBranchId);
        const target =
          sameBrain.find((branch) => branch.isMain === true) ??
          sameBrain.find((branch) => branch.name.trim().toLowerCase() === "main");
        if (!source || !target) {
          reject(new Error("Both branches must belong to this Brain."));
          return;
        }
        const belongsTo = (branch: typeof target) => (node: (typeof loadedNodes)[number]) =>
          node.localOwnerId === ownerId &&
          (node.branch_id === branch.id ||
            node.branch_id === branch.name ||
            (branch.isMain === true && !node.branch_id));
        resolve(
          compareBranchWithMain(
            loadedNodes.filter(belongsTo(target)) as unknown as MergeNode[],
            loadedNodes.filter(belongsTo(source)) as unknown as MergeNode[],
          ),
        );
      };

      const brainRequest = tx.objectStore("brains").get(brainId);
      brainRequest.onsuccess = () => {
        brain = brainRequest.result as typeof brain;
        settle();
      };
      brainRequest.onerror = () => reject(new Error("Could not read the Brain."));
      const branchesRequest = tx.objectStore("branches").index("brain_id").getAll(brainId);
      branchesRequest.onsuccess = () => {
        branches = branchesRequest.result as typeof branches;
        settle();
      };
      branchesRequest.onerror = () => reject(new Error("Could not read Brain branches."));
      const nodesRequest = tx.objectStore("nodes").index("brain_id").getAll(brainId);
      nodesRequest.onsuccess = () => {
        allNodes = nodesRequest.result as typeof allNodes;
        settle();
      };
      nodesRequest.onerror = () => reject(new Error("Could not read Brain nodes."));
      tx.onabort = () => reject(new Error("Brain branch comparison was aborted."));
    });
  },

  /**
   * Merge one device-local branch into another (by default the Brain's main
   * branch) in a single transaction: read both snapshots, merge, write, or write
   * nothing at all when the merge reports a conflict.
   *
   * The merge is reviewed first by the caller (`mergeBranchSnapshots` exposes the
   * plan on its own), and this method never guesses: a node both sides changed, an
   * id collision, a dangling answer or a lost starting question leaves the store
   * byte-for-byte unchanged. Nodes the branch added are copied under fresh ids so
   * one node id never belongs to two branches.
   */
  async mergeLocalBrainBranch<
    TBranch extends {
      id: string;
      brain_id: string;
      name: string;
      isMain?: boolean;
      localOwnerId?: string;
      root_node_id?: string | null;
      baseline_node_fingerprints?: Record<string, string>;
    },
    TNode extends {
      id: string;
      brain_id: string;
      branch_id?: string;
      localOwnerId?: string;
      forked_from_node_id?: string;
      if_true_node_id?: string | null;
      if_false_node_id?: string | null;
    },
  >(
    brainId: string,
    sourceBranchId: string,
    ownerId: string,
    targetBranchId?: string,
    options: LocalBranchMergeOptions = {},
  ): Promise<LocalBranchMergeResult> {
    if (!brainId || !sourceBranchId || !ownerId) {
      throw new Error("Brain, branch and owner IDs are required.");
    }
    const strategy = options.strategy ?? "merge-commits";
    if (strategy !== "merge-commits" && strategy !== "squash" && strategy !== "rebase") {
      throw new Error("Unknown local Brain branch merge strategy.");
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes", "pull_requests"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const nodeStore = tx.objectStore("nodes");
      const pullRequestStore = tx.objectStore("pull_requests");

      let brain:
        | {
            id: string;
            localOwnerId?: string;
            __cloudMetadataOnly?: boolean;
            root_node_id?: string | null;
          }
        | undefined;
      let branches: TBranch[] | undefined;
      let allNodes: TNode[] | undefined;
      let failure: Error | null = null;
      let output: LocalBranchMergeResult | undefined;
      let started = false;

      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };

      const maybeMerge = () => {
        if (failure || started || !brain || !branches || !allNodes) return;
        started = true;

        if (brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }

        if ((brain as { releaseImmutability?: boolean }).releaseImmutability) {
          abortWith(new Error("This Brain is released and frozen on this device. Turn Release Immutability off to merge."));
          return;
        }

        const sameBrain = branches.filter((branch) => branch.brain_id === brainId);
        const source = sameBrain.find((branch) => branch.id === sourceBranchId);
        if (!source) {
          abortWith(new Error("The branch to merge is not part of this Brain."));
          return;
        }
        const target = targetBranchId
          ? sameBrain.find((branch) => branch.id === targetBranchId)
          : (sameBrain.find((branch) => branch.isMain === true) ??
            sameBrain.find((branch) => branch.name.trim().toLowerCase() === "main"));
        if (!target) {
          abortWith(new Error("This Brain has no main branch to merge into."));
          return;
        }
        if (target.id === source.id) {
          abortWith(new Error("Choose a different branch to merge into."));
          return;
        }
        if (
          (source.localOwnerId !== undefined && source.localOwnerId !== ownerId) ||
          (target.localOwnerId !== undefined && target.localOwnerId !== ownerId)
        ) {
          abortWith(new Error("Branch belongs to another or unverified account."));
          return;
        }
        const defaultBranch = sameBrain.find((branch) => branch.isMain === true) ??
          sameBrain.find((branch) => branch.name.trim().toLowerCase() === "main");
        if (
          options.deleteSource &&
          (source.isMain === true || source.name.trim().toLowerCase() === "main" ||
            defaultBranch?.id === source.id)
        ) {
          abortWith(new Error("The default branch cannot be deleted by a merge."));
          return;
        }

        const belongsTo = (branch: TBranch) => {
          const isDefault = branch.isMain === true;
          return (node: TNode) =>
            node.localOwnerId === ownerId &&
            (node.branch_id === branch.id ||
              node.branch_id === branch.name ||
              (isDefault && !node.branch_id));
        };
        const targetNodes = allNodes.filter(belongsTo(target));
        const sourceNodes = allNodes.filter(belongsTo(source));
        if (sourceNodes.length === 0) {
          abortWith(new Error("This branch has no nodes to merge."));
          return;
        }

        let plan: MergePlan<MergeNode>;
        try {
          plan = mergeBranchSnapshots({
            mainNodes: targetNodes as unknown as MergeNode[],
            mainRootId: target.root_node_id ?? null,
            branchNodes: sourceNodes as unknown as MergeNode[],
            branchRootId: source.root_node_id ?? null,
            baseline: source.baseline_node_fingerprints ?? null,
            idFactory: () => crypto.randomUUID(),
            strategy,
          });
        } catch (error) {
          abortWith(error instanceof Error ? error : new Error("Could not plan the local Brain branch merge."));
          return;
        }

        if (plan.conflicts.length > 0) {
          output = { status: "conflicts", summary: plan.summary, conflicts: plan.conflicts, strategy };
          return;
        }

        try {
          // Remove source rows first when the strategy explicitly consumes the
          // branch. The target snapshot is then replaced and the optional PR
          // record is written in this same transaction, so a failure cannot
          // leave a half-merged branch or a misleading success record.
          if (options.deleteSource) {
            branchStore.delete(source.id);
            for (const node of sourceNodes) nodeStore.delete(node.id);
          }
          for (const node of targetNodes) nodeStore.delete(node.id);
          for (const node of plan.nodes) {
            nodeStore.put({
              ...(node as unknown as TNode),
              brain_id: brainId,
              branch_id: target.id,
              localOwnerId: ownerId,
            });
          }
          branchStore.put({ ...target, root_node_id: plan.rootNodeId });
          if (target.isMain === true && brain.root_node_id !== plan.rootNodeId) {
            brainStore.put({ ...brain, root_node_id: plan.rootNodeId });
          }
          let pullRequest: PullRequest | undefined;
          if (options.recordPullRequest) {
            const now = Date.now();
            pullRequest = {
              id: `merge-pr-${source.id}`,
              brain_id: brainId,
              title: strategy === "squash"
                ? `Squash-merge ${source.name}`
                : `Merge ${source.name} into ${target.name}`,
              description: `${plan.summary.updated} node(s) updated, ${plan.summary.added} added, ${plan.summary.keptFromMain} main-only node(s) ${strategy === "squash" ? "dropped" : "kept"}.`,
              source_branch: source.name,
              target_branch: target.name,
              status: "merged",
              created_at: now,
              merged_at: now,
            };
            pullRequestStore.put(pullRequest);
          }
          output = { status: "merged", summary: plan.summary, conflicts: [], strategy, pullRequest };
        } catch (error) {
          abortWith(
            error instanceof Error ? error : new Error("Could not write the merged branch."),
          );
        }
      };

      const brainRequest = brainStore.get(brainId);
      brainRequest.onsuccess = () => {
        brain = brainRequest.result as typeof brain;
        maybeMerge();
      };
      brainRequest.onerror = () =>
        abortWith(brainRequest.error ?? new Error("Could not read the Brain."));

      const branchesRequest = branchStore.index("brain_id").getAll(brainId);
      branchesRequest.onsuccess = () => {
        branches = branchesRequest.result as TBranch[];
        maybeMerge();
      };
      branchesRequest.onerror = () =>
        abortWith(branchesRequest.error ?? new Error("Could not read Brain branches."));

      const nodesRequest = nodeStore.index("brain_id").getAll(brainId);
      nodesRequest.onsuccess = () => {
        allNodes = nodesRequest.result as TNode[];
        maybeMerge();
      };
      nodesRequest.onerror = () =>
        abortWith(nodesRequest.error ?? new Error("Could not read Brain nodes."));

      tx.oncomplete = () => {
        if (!output) {
          reject(failure ?? new Error("Brain branch merge completed without a result."));
          return;
        }
        resolve(output);
      };
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not merge the local Brain branch."));
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error("Local Brain branch merge was aborted."));
    });
  },

  /** Delete one local branch and its nodes only after verifying Brain ownership. */
  async deleteLocalBrainBranch(
    branchId: string,
    brainId: string,
    activeBranchName: string,
    ownerId: string,
  ): Promise<void> {
    if (!branchId || !brainId || !ownerId)
      throw new Error("Brain, branch and owner IDs are required.");
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const nodeStore = tx.objectStore("nodes");
      const brainRequest = brainStore.get(brainId);
      const branchRequest = branchStore.get(branchId);
      let brain: { localOwnerId?: string; __cloudMetadataOnly?: boolean } | undefined;
      let branch: { brain_id?: string; name?: string; isMain?: boolean } | undefined;
      let brainDone = false;
      let branchDone = false;
      let failure: Error | null = null;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const remove = () => {
        if (failure || !brainDone || !branchDone) return;
        const currentBrain = brain;
        const currentBranch = branch;
        if (!currentBrain) {
          abortWith(new Error("Brain not found."));
          return;
        }
        if (currentBrain.localOwnerId !== ownerId || currentBrain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        if (!currentBranch || currentBranch.brain_id !== brainId) {
          abortWith(new Error("Branch not found in this Brain."));
          return;
        }
        if (currentBranch.isMain === true || currentBranch.name === activeBranchName) {
          abortWith(new Error("The default or active branch cannot be deleted."));
          return;
        }
        branchStore.delete(branchId);
        const cursorRequest = nodeStore.index("brain_id").openCursor(brainId);
        cursorRequest.onerror = () =>
          abortWith(cursorRequest.error ?? new Error("Could not find branch nodes."));
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          const node = cursor.value as { branch_id?: string; localOwnerId?: string };
          if (node.localOwnerId === ownerId && (node.branch_id === branchId || node.branch_id === currentBranch.name)) cursor.delete();
          cursor.continue();
        };
      };
      brainRequest.onsuccess = () => { brain = brainRequest.result; brainDone = true; remove(); };
      branchRequest.onsuccess = () => { branch = branchRequest.result; branchDone = true; remove(); };
      brainRequest.onerror = () => abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      branchRequest.onerror = () => abortWith(branchRequest.error ?? new Error("Could not verify branch ownership."));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not delete local Brain branch."));
      tx.onabort = () => reject(failure ?? new Error("Local Brain branch deletion was aborted."));
    });
  },

  /** Rename a branch and canonicalize legacy name-based node references. */
  async renameLocalBrainBranch(
    branchId: string,
    brainId: string,
    name: string,
    ownerId: string,
  ): Promise<void> {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80)
      throw new Error("Branch names must contain 1–80 characters.");
    if (!ownerId) throw new Error("A verified local owner is required.");
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const nodeStore = tx.objectStore("nodes");
      const brainRequest = brainStore.get(brainId);
      const branchesRequest = branchStore.getAll();
      const nodesRequest = nodeStore.index("brain_id").getAll(brainId);
      let brain: { localOwnerId?: string; __cloudMetadataOnly?: boolean } | undefined;
      let branches:
        | Array<{ id: string; brain_id: string; name: string; root_node_id?: string | null }>
        | undefined;
      let nodes: Array<{ id: string; localOwnerId?: string; branch_id?: string }> | undefined;
      let brainDone = false;
      let branchesDone = false;
      let nodesDone = false;
      let failure: Error | null = null;
      let applied = false;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const apply = () => {
        if (failure || applied || !brainDone || !branchesDone || !nodesDone) return;
        const currentBrain = brain;
        const currentBranches = branches;
        const currentNodes = nodes;
        if (!currentBrain || !currentBranches || !currentNodes) {
          abortWith(new Error("Brain not found."));
          return;
        }
        applied = true;
        if (currentBrain.localOwnerId !== ownerId || currentBrain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        const current = currentBranches.find((item) => item.id === branchId && item.brain_id === brainId);
        if (!current) {
          abortWith(new Error("Branch not found in this Brain."));
          return;
        }
        if (currentBranches.some((item) =>
          item.brain_id === brainId &&
          item.id !== branchId &&
          item.name.toLowerCase() === cleanName.toLowerCase()
        )) {
          abortWith(new Error("A branch with that name already exists in this Brain."));
          return;
        }
        branchStore.put({ ...current, name: cleanName });
        for (const node of currentNodes) {
          if (node.localOwnerId === ownerId && node.branch_id === current.name) {
            nodeStore.put({ ...node, branch_id: branchId });
          }
        }
      };
      brainRequest.onsuccess = () => { brain = brainRequest.result; brainDone = true; apply(); };
      branchesRequest.onsuccess = () => { branches = branchesRequest.result; branchesDone = true; apply(); };
      nodesRequest.onsuccess = () => { nodes = nodesRequest.result; nodesDone = true; apply(); };
      brainRequest.onerror = () => abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      branchesRequest.onerror = () => abortWith(branchesRequest.error ?? new Error("Could not validate branch names."));
      nodesRequest.onerror = () => abortWith(nodesRequest.error ?? new Error("Could not read branch nodes."));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not rename local Brain branch."));
      tx.onabort = () => reject(failure ?? new Error("Local Brain branch rename was aborted."));
    });
  },

  /** Change the default local branch without losing legacy untagged main nodes. */
  async setLocalBrainDefaultBranch(brainId: string, name: string, ownerId: string): Promise<void> {
    if (!brainId || !name || !ownerId)
      throw new Error("Brain, default branch and owner are required.");
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["brains", "branches", "nodes"], "readwrite");
      const brainStore = tx.objectStore("brains");
      const branchStore = tx.objectStore("branches");
      const nodeStore = tx.objectStore("nodes");
      const brainRequest = brainStore.get(brainId);
      const branchRequest = branchStore.index("brain_id").getAll(brainId);
      const nodeRequest = nodeStore.index("brain_id").getAll(brainId);
      let brain: { id: string; localOwnerId?: string; __cloudMetadataOnly?: boolean; root_node_id?: string | null } | undefined;
      let branches: Array<{ id: string; name: string; isMain?: boolean; root_node_id?: string | null }> | undefined;
      let nodes: Array<{ id: string; localOwnerId?: string; branch_id?: string; node_type?: string }> | undefined;
      let brainDone = false;
      let branchesDone = false;
      let nodesDone = false;
      let failure: Error | null = null;
      let applied = false;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      const apply = () => {
        if (failure || applied || !brainDone || !branchesDone || !nodesDone) return;
        const currentBrain = brain;
        const currentBranches = branches;
        const currentNodes = nodes;
        if (!currentBrain || !currentBranches || !currentNodes) {
          abortWith(new Error("Brain not found."));
          return;
        }
        applied = true;
        if (currentBrain.localOwnerId !== ownerId || currentBrain.__cloudMetadataOnly) {
          abortWith(new Error("Brain belongs to another or unverified account."));
          return;
        }
        const target = currentBranches.find((item) => item.name === name);
        const previous = currentBranches.find((item) => item.isMain === true) ??
          currentBranches.find((item) => item.name === "main");
        if (!target) {
          abortWith(new Error("Default branch not found in this Brain."));
          return;
        }
        if (!previous) {
          abortWith(new Error("A current default branch must exist before it can be changed."));
          return;
        }
        if (previous.id !== target.id) {
          const legacyMainRoot = previous.root_node_id ?? currentBrain.root_node_id ?? null;
          for (const node of currentNodes) {
            if (!node.branch_id && node.localOwnerId === ownerId) {
              nodeStore.put({ ...node, branch_id: previous.id });
            }
          }
          branchStore.put({ ...previous, root_node_id: legacyMainRoot, isMain: false });
        }
        const targetNodes = currentNodes.filter((node) =>
          node.localOwnerId === ownerId &&
          (node.branch_id === target.id ||
            node.branch_id === target.name ||
            (target.id === previous.id && !node.branch_id))
        );
        const targetRoot = target.root_node_id ??
          (target.id === previous.id ? currentBrain.root_node_id : null) ??
          targetNodes.find((node) => node.node_type === "question")?.id ??
          targetNodes[0]?.id ??
          null;
        branchStore.put({ ...target, root_node_id: targetRoot, isMain: true });
        for (const item of currentBranches) {
          if (item.id !== previous.id && item.id !== target.id) {
            branchStore.put({ ...item, isMain: false });
          }
        }
        brainStore.put({ ...currentBrain, root_node_id: targetRoot });
      };
      brainRequest.onsuccess = () => { brain = brainRequest.result; brainDone = true; apply(); };
      branchRequest.onsuccess = () => { branches = branchRequest.result; branchesDone = true; apply(); };
      nodeRequest.onsuccess = () => { nodes = nodeRequest.result; nodesDone = true; apply(); };
      brainRequest.onerror = () => abortWith(brainRequest.error ?? new Error("Could not verify Brain ownership."));
      branchRequest.onerror = () => abortWith(branchRequest.error ?? new Error("Could not load Brain branches."));
      nodeRequest.onerror = () => abortWith(nodeRequest.error ?? new Error("Could not load Brain nodes."));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(failure ?? tx.error ?? new Error("Could not update default Brain branch."));
      tx.onabort = () => reject(failure ?? new Error("Default branch update was aborted."));
    });
  },

  async getAll<T>(storeName: string): Promise<T[]> {
    return withStorageFallback(
      `getAll(${storeName})`,
      async () => {
        const db = await openDB();
        return new Promise<T[]>((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const store = tx.objectStore(storeName);
          const request = store.getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      },
      [],
    );
  },

  async getAllByIndex<T>(storeName: string, indexName: string, key: string): Promise<T[]> {
    return withStorageFallback(
      `getAllByIndex(${storeName},${indexName})`,
      async () => {
        const db = await openDB();
        return new Promise<T[]>((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const store = tx.objectStore(storeName);
          const index = store.index(indexName);
          const request = index.getAll(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      },
      [],
    );
  },

  /** Indexed query failing loudly when local storage is unreadable. */
  async getAllByIndexStrict<T>(storeName: string, indexName: string, key: string): Promise<T[]> {
    const db = await openDB();
    return new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const index = store.index(indexName);
      const request = index.getAll(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Indexed local read failed"));
    });
  },

  /** Authoritative local writes must fail if persistence is unavailable. */
  async putStrict<T = unknown>(storeName: string, value: T): Promise<void> {
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Local write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local write aborted"));
      tx.objectStore(storeName).put(value);
    });
  },

  /** Persist a batch without the best-effort in-memory fallback. */
  async putAllStrict<T = unknown>(storeName: string, values: T[]): Promise<void> {
    if (values.length === 0) return;
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Local batch write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local batch write aborted"));
      const store = tx.objectStore(storeName);
      for (const value of values) store.put(value);
    });
  },

  /** Create a mission and all of its milestones as one durable transaction. */
  async saveMissionWithMilestones<
    TMission extends { id: string; localOwnerId?: string },
    TMilestone extends { id: string; missionId: string; localOwnerId?: string },
  >(mission: TMission, milestones: TMilestone[], ownerId: string): Promise<void> {
    if (
      !ownerId ||
      !mission.id ||
      mission.localOwnerId !== ownerId ||
      milestones.some(
        (item) => !item.id || item.missionId !== mission.id || item.localOwnerId !== ownerId,
      ) ||
      new Set(milestones.map((item) => item.id)).size !== milestones.length
    ) {
      throw new Error("Mission ownership or milestone references are invalid.");
    }
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["missions", "milestones"], "readwrite");
      const missions = tx.objectStore("missions");
      const milestoneStore = tx.objectStore("milestones");
      let failure: Error | null = null;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Mission save failed."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Mission save aborted."));
      const existing = missions.get(mission.id);
      existing.onerror = () =>
        abortWith(existing.error ?? new Error("Could not check mission ID."));
      existing.onsuccess = () => {
        if (existing.result !== undefined) {
          abortWith(new Error("Mission ID already exists."));
          return;
        }
        try {
          missions.add(mission);
          for (const milestone of milestones) milestoneStore.add(milestone);
        } catch (error) {
          abortWith(error instanceof Error ? error : new Error("Mission save failed."));
        }
      };
    });
  },

  /** Toggle one owned milestone and recompute its parent progress atomically. */
  async toggleOwnedMissionMilestone(
    milestoneId: string,
    ownerId: string,
  ): Promise<{
    mission: { id: string; localOwnerId?: string; progress: number };
    milestone: {
      id: string;
      missionId: string;
      localOwnerId?: string;
      completed: boolean;
      completedAt?: number;
    };
  }> {
    if (!milestoneId || !ownerId) throw new Error("Milestone and account IDs are required.");
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["missions", "milestones"], "readwrite");
      const missionStore = tx.objectStore("missions");
      const milestoneStore = tx.objectStore("milestones");
      let failure: Error | null = null;
      let result: {
        mission: { id: string; localOwnerId?: string; progress: number };
        milestone: {
          id: string;
          missionId: string;
          localOwnerId?: string;
          completed: boolean;
          completedAt?: number;
        };
      } | null = null;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      tx.oncomplete = () => {
        if (result) resolve(result);
        else reject(failure ?? new Error("Milestone update did not commit."));
      };
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Milestone update failed."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Milestone update aborted."));

      const milestoneRequest = milestoneStore.get(milestoneId);
      milestoneRequest.onerror = () =>
        abortWith(milestoneRequest.error ?? new Error("Could not read milestone."));
      milestoneRequest.onsuccess = () => {
        const previousMilestone = milestoneRequest.result as
          | {
              id: string;
              missionId: string;
              localOwnerId?: string;
              completed?: boolean;
              completedAt?: number;
            }
          | undefined;
        if (!previousMilestone || previousMilestone.localOwnerId !== ownerId) {
          abortWith(new Error("Milestone not found for the active account."));
          return;
        }
        const missionRequest = missionStore.get(previousMilestone.missionId);
        missionRequest.onerror = () =>
          abortWith(missionRequest.error ?? new Error("Could not read mission."));
        missionRequest.onsuccess = () => {
          const previousMission = missionRequest.result as
            { id: string; localOwnerId?: string; progress?: number } | undefined;
          if (!previousMission || previousMission.localOwnerId !== ownerId) {
            abortWith(new Error("Mission not found for the active account."));
            return;
          }
          const allRequest = milestoneStore.getAll();
          allRequest.onerror = () =>
            abortWith(allRequest.error ?? new Error("Could not read milestones."));
          allRequest.onsuccess = () => {
            const nextMilestone = {
              ...previousMilestone,
              completed: !previousMilestone.completed,
              completedAt: !previousMilestone.completed ? Date.now() : undefined,
            };
            const relevant = (
              allRequest.result as Array<{
                id: string;
                missionId: string;
                localOwnerId?: string;
                completed?: boolean;
              }>
            ).filter(
              (item) => item.missionId === previousMission.id && item.localOwnerId === ownerId,
            );
            const nextRelevant = relevant.map((item) =>
              item.id === nextMilestone.id ? nextMilestone : item,
            );
            const completed = nextRelevant.filter((item) => item.completed).length;
            const nextMission = {
              ...previousMission,
              progress:
                nextRelevant.length === 0 ? 0 : Math.round((completed / nextRelevant.length) * 100),
            };
            try {
              milestoneStore.put(nextMilestone);
              missionStore.put(nextMission);
              result = { mission: nextMission, milestone: nextMilestone };
            } catch (error) {
              abortWith(error instanceof Error ? error : new Error("Milestone update failed."));
            }
          };
        };
      };
    });
  },

  async put<T = unknown>(storeName: string, value: T): Promise<void> {
    await withStorageFallback(
      `put(${storeName})`,
      async () => {
        const db = await openDB();
        // F2: resolve on tx.oncomplete (NOT the request-level success callback).
        // The request success event fires when the request is queued, not when
        // the transaction commits. If the transaction later aborts (quota error,
        // version change), the Promise would already have resolved — caller
        // thinks the write succeeded but the data was rolled back.
        // tx.oncomplete is the only durable signal.
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          store.put(value);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      },
      undefined,
    );
  },

  /**
   * Persists many values to a single store inside ONE transaction. This is
   * dramatically faster than awaiting idb.put() in a loop (which opens a new
   * transaction per item).
   */
  async putAll<T = unknown>(storeName: string, values: T[]): Promise<void> {
    if (values.length === 0) return;
    await withStorageFallback(
      `putAll(${storeName})`,
      async () => {
        const db = await openDB();
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          for (const value of values) {
            store.put(value);
          }
        });
      },
      undefined,
    );
  },

  /** Delete an owned mission and its owned milestones atomically. */
  async deleteMissionWithMilestones(missionId: string, ownerId: string): Promise<void> {
    if (!missionId || !ownerId) throw new Error("Mission and owner IDs are required.");
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["missions", "milestones"], "readwrite");
      const missionStore = tx.objectStore("missions");
      const milestoneStore = tx.objectStore("milestones");
      let failure: Error | null = null;
      let mission: { id?: string; localOwnerId?: string } | undefined;
      let milestones: Array<{ id: string; missionId?: string; localOwnerId?: string }> = [];
      let missionReady = false;
      let milestonesReady = false;

      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Mission deletion failed."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Mission deletion was aborted."));

      const missionRequest = missionStore.get(missionId);
      missionRequest.onerror = () =>
        abortWith(missionRequest.error ?? new Error("Could not read mission."));
      missionRequest.onsuccess = () => {
        mission = missionRequest.result;
        missionReady = true;
        applyDeletes();
      };

      const milestonesRequest = milestoneStore.getAll();
      milestonesRequest.onerror = () =>
        abortWith(milestonesRequest.error ?? new Error("Could not read milestones."));
      milestonesRequest.onsuccess = () => {
        milestones = milestonesRequest.result as typeof milestones;
        milestonesReady = true;
        applyDeletes();
      };

      const applyDeletes = () => {
        if (failure || !missionReady || !milestonesReady) return;
        if (!mission || mission.localOwnerId !== ownerId) {
          abortWith(new Error("Mission not found for the active account."));
          return;
        }
        for (const milestone of milestones) {
          if (milestone.missionId === missionId && milestone.localOwnerId === ownerId) {
            milestoneStore.delete(milestone.id);
          }
        }
        missionStore.delete(missionId);
      };
    });
  },

  /** Delete a record without converting storage failures into success. */
  /** Reset one overdue daily mission and its owned milestones atomically. */
  async resetOwnedDailyMission(
    missionId: string,
    ownerId: string,
    today: string,
  ): Promise<boolean> {
    if (!missionId || !ownerId || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      throw new Error("Mission, account and reset date are required.");
    }
    const db = await openDB();
    return new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(["missions", "milestones"], "readwrite");
      const missionStore = tx.objectStore("missions");
      const milestoneStore = tx.objectStore("milestones");
      let failure: Error | null = null;
      let reset = false;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };
      tx.oncomplete = () => resolve(reset);
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Daily mission reset failed."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Daily mission reset aborted."));

      const missionRequest = missionStore.get(missionId);
      missionRequest.onerror = () =>
        abortWith(missionRequest.error ?? new Error("Could not read daily mission."));
      missionRequest.onsuccess = () => {
        const mission = missionRequest.result as {
          id: string; localOwnerId?: string; repeatsDaily?: boolean;
          lastDailyReset?: string; createdAt?: number; progress: number; [key: string]: unknown;
        } | undefined;
        if (!mission || mission.localOwnerId !== ownerId) {
          abortWith(new Error("Daily mission not found for the active account."));
          return;
        }
        const effectiveLastReset = mission.lastDailyReset ??
          (typeof mission.createdAt === "number" && Number.isFinite(mission.createdAt)
            ? formatLocalDate(mission.createdAt)
            : undefined);
        if (!mission.repeatsDaily || !effectiveLastReset ||
            effectiveLastReset >= today || mission.progress <= 0) {
          reset = false;
          return;
        }

        const milestonesRequest = milestoneStore.getAll();
        milestonesRequest.onerror = () =>
          abortWith(milestonesRequest.error ?? new Error("Could not read daily milestones."));
        milestonesRequest.onsuccess = () => {
          const ownedMilestones = (
            milestonesRequest.result as Array<{
              id: string;
              missionId: string;
              localOwnerId?: string;
              completed?: boolean;
              completedAt?: number;
            }>
          ).filter((item) => item.missionId === missionId && item.localOwnerId === ownerId);
          try {
            for (const milestone of ownedMilestones) {
              if (milestone.completed || milestone.completedAt !== undefined) {
                milestoneStore.put({ ...milestone, completed: false, completedAt: undefined });
              }
            }
            missionStore.put({ ...mission, progress: 0, lastDailyReset: today });
            reset = true;
          } catch (error) {
            abortWith(error instanceof Error ? error : new Error("Daily mission reset failed."));
          }
        };
      };
    });
  },

  async deleteStrict(storeName: string, key: string): Promise<void> {
    const db = await openDB();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Local delete failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local delete aborted"));
      tx.objectStore(storeName).delete(key);
    });
  },

  async delete(storeName: string, key: string): Promise<void> {
    await withStorageFallback(
      `delete(${storeName})`,
      async () => {
        const db = await openDB();
        // F2: same durability fix as put() — resolve on tx.oncomplete.
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          store.delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      },
      undefined,
    );
  },

  /**
   * Deletes many keys from one store in a single transaction.
   */
  async deleteAll(storeName: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await withStorageFallback(
      `deleteAll(${storeName})`,
      async () => {
        const db = await openDB();
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          for (const key of keys) {
            store.delete(key);
          }
        });
      },
      undefined,
    );
  },

  async clear(storeName: string): Promise<void> {
    await withStorageFallback(
      `clear(${storeName})`,
      async () => {
        const db = await openDB();
        // F2: same durability fix as put() — resolve on tx.oncomplete.
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          const store = tx.objectStore(storeName);
          store.clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      },
      undefined,
    );
  },

  /**
   * Delete only records whose explicit local owner matches the active account.
   * Unowned legacy records, other accounts and shared browser preferences are
   * deliberately retained. Brain nodes are deleted only with owned parent brains.
   */
  async clearOwnedLocalData(ownerId: string): Promise<Record<string, number>> {
    if (!ownerId) throw new Error("An active account owner is required.");
    const db = await openDB();
    const ownerStores = [
      "brains", "nodes", "branches", "posts", "stories", "comments", "conversations",
      "messages", "notifications", "communities", "checkins", "missions",
      "milestones", "habits", "xp_events", "reputation", "skills",
      "realtime_sessions", "library_entries", "boards", "pins", "pathways",
      "daily_challenges", "user_challenge_attempts",
    ].filter((name) => db.objectStoreNames.contains(name));
    if (ownerStores.length === 0) return {};
    return new Promise((resolve, reject) => {
      const tx = db.transaction(ownerStores, "readwrite");
      const snapshots = new Map<string, Array<Record<string, unknown>>>();
      const deleted: Record<string, number> = {};
      let remaining = ownerStores.length;
      let failure: Error | null = null;
      const abortWith = (error: Error) => {
        if (failure) return;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction may already be inactive */
        }
      };

      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Account data clear failed."));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Account data clear aborted."));

      for (const name of ownerStores) {
        const request = tx.objectStore(name).getAll();
        request.onerror = () =>
          abortWith(request.error ?? new Error("Could not inspect local account data."));
        request.onsuccess = () => {
          if (failure) return;
          snapshots.set(name, request.result as Array<Record<string, unknown>>);
          remaining -= 1;
          if (remaining !== 0) return;

          const ownedBrainIds = new Set(
            (snapshots.get("brains") ?? [])
              .filter(
                (record) => record.localOwnerId === ownerId && record.__cloudMetadataOnly !== true,
              )
              .map((record) => String(record.id)),
          );

          for (const storeName of ownerStores) {
            const store = tx.objectStore(storeName);
            const records = snapshots.get(storeName) ?? [];
            let removed = 0;
            for (const record of records) {
              const isOwned =
                storeName === "nodes" || storeName === "branches"
                  ? ownedBrainIds.has(String(record.brain_id)) &&
                    (record.localOwnerId === undefined || record.localOwnerId === ownerId)
                  : storeName === "habits" || storeName === "pathways"
                    ? record.authorId === ownerId
                    : storeName === "stories" || storeName === "user_challenge_attempts"
                      ? record.userId === ownerId
                      : storeName === "realtime_sessions"
                        ? record.hostUserId === ownerId
                        : storeName === "library_entries"
                          ? record.curatedBy === ownerId
                          : storeName === "boards" || storeName === "pins"
                            ? record.ownerId === ownerId
                            : record.localOwnerId === ownerId;
              if (!isOwned || record.id === undefined) continue;
              store.delete(record.id as IDBValidKey);
              removed += 1;
            }
            if (removed > 0) deleted[storeName] = removed;
          }
        };
      }
    });
  },

  /** Clear IndexedDB in one transaction; never treat blocked storage as success. */
  async clearAllStrict(): Promise<void> {
    const db = await openDB();
    const names = Array.from(db.objectStoreNames);
    if (names.length === 0) return;
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(names, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Local clear failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Local clear aborted"));
      for (const name of names) tx.objectStore(name).clear();
    });
  },

  /**
   * Clears every object store. This is destructive and is only used by the
   * admin-gated "Refresh data" action in Settings.
   */
  async clearAll(storeNames?: string[]): Promise<void> {
    await withStorageFallback(
      "clearAll",
      async () => {
        const db = await openDB();
        const names =
          storeNames && storeNames.length > 0 ? storeNames : Array.from(db.objectStoreNames);
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(names, "readwrite");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          for (const name of names) {
            tx.objectStore(name).clear();
          }
        });
      },
      undefined,
    );
  },

  storeNames(): Promise<string[]> {
    return withStorageFallback(
      "storeNames",
      async () => {
        const db = await openDB();
        return Array.from(db.objectStoreNames);
      },
      [],
    );
  },
};
