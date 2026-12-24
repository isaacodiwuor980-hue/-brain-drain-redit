import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const BrainIdSchema = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const BrainSnapshotSchema = z.object({
  id: BrainIdSchema,
  title: z.string().trim().min(1).max(300),
  category: z.string().max(300).optional(),
  description: z.string().max(20000).optional(),
  root_node_id: z.string().max(120).nullable().optional(),
  repo_status: z.enum(["private", "public_repo", "archived"]).optional(),
  active_branch: z.string().max(120).optional(),
  isFavorite: z.boolean().optional(),
  brain_type: z.enum(["knowledge", "method", "project", "decision"]).optional(),
  summary: z.string().max(5000).optional(),
  tags: z.array(z.string().max(120)).max(50).optional(),
  related_brain_ids: z.array(BrainIdSchema).max(100).optional(),
  source_refs: z.array(z.object({
    type: z.enum(["post", "brain", "url"]),
    id: z.string().min(1).max(500),
    label: z.string().max(500).optional(),
  })).max(100).optional(),
  contributors: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    role: z.string().max(160).optional(),
  })).max(100).optional(),
});
const BrainNodeSnapshotSchema = z.object({
  id: BrainIdSchema,
  brain_id: BrainIdSchema,
  node_type: z.enum(["question", "outcome"]),
  question_text: z.string().max(10000).optional(),
  result_text: z.string().max(10000).optional(),
  next_steps: z.string().max(10000).optional(),
  if_true_node_id: z.string().max(120).nullable().optional(),
  if_false_node_id: z.string().max(120).nullable().optional(),
  attachments: z.array(z.unknown()).max(100).optional(),
  position: z.record(z.string(), z.unknown()).optional(),
  branch_id: z.string().max(120).optional(),
  forked_from_node_id: z.string().max(120).optional(),
  skillRef: z.record(z.string(), z.unknown()).optional(),
  habitNote: z.record(z.string(), z.unknown()).optional(),
});
const SaveBrainSnapshotSchema = z.object({
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  operationId: z.string().uuid(),
  brain: BrainSnapshotSchema,
  nodes: z.array(BrainNodeSnapshotSchema).max(500),
}).strict();

function brainSnapshotFeatureGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.brainSnapshotCas || !config.features.brainSnapshotCasEnabled) {
    res.status(404).json({ error: "Brain cloud sync is unavailable.", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("brain_snapshot_cas_v1")(req, res, next);
}

function brainSnapshotErrorCode(error: unknown): string {
  if (!(error instanceof SupabaseError) || typeof error.body !== "string") return "";
  try {
    const parsed = JSON.parse(error.body) as Record<string, unknown>;
    return typeof parsed.code === "string" ? parsed.code : "";
  } catch {
    return "";
  }
}

function failBrainSnapshot(res: Response, error: unknown, fallback: string, hideForbidden = false): void {
  const code = brainSnapshotErrorCode(error);
  if (code === "42501") {
    res.status(hideForbidden ? 404 : 403).json({
      error: hideForbidden ? "Brain not found." : "You do not own this Brain.",
      code: "BRAIN_SNAPSHOT_FORBIDDEN",
    });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Brain not found.", code: "BRAIN_SNAPSHOT_NOT_FOUND" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid Brain snapshot.", code: "INVALID_BRAIN_SNAPSHOT" });
    return;
  }
  if (code === "40001") {
    res.status(409).json({ error: "The cloud Brain changed since this local revision. Reload or reconcile before saving.", code: "BRAIN_SNAPSHOT_CONFLICT" });
    return;
  }
  if (code === "55000") {
    res.status(409).json({ error: "This Brain cannot be synchronized yet. Attachments require the private media-sync path.", code: "BRAIN_SNAPSHOT_NOT_READY" });
    return;
  }
  res.status(503).json({ error: fallback, code: "BRAIN_SNAPSHOT_UNAVAILABLE" });
}

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  // B-3 fix: z.coerce.boolean() treats ANY non-empty string as true, so
  // `?mine=false` was coerced to true → guests got 401 instead of the public
  // list. Preprocess the raw string so only "true"/"1"/"yes" map to true.
  mine: z
    .preprocess((v) => {
      if (typeof v === "boolean") return v;
      if (typeof v === "string") return ["true", "1", "yes"].includes(v.toLowerCase());
      return false;
    }, z.boolean())
    .default(false),
});

interface BrainRow {
  id: string;
  author_id: string | null;
  title: string;
  category: string;
  description: string;
  root_node_id: string | null;
  is_public: boolean;
  is_favorite: boolean;
  repo_status: string | null;
  active_branch: string | null;
  created_at: string;
  client_metadata?: unknown;
}

interface BrainNodeRow {
  id: string;
  brain_id: string;
  node_type: "question" | "outcome";
  question_text: string | null;
  result_text: string | null;
  next_steps: string | null;
  if_true_node_id: string | null;
  if_false_node_id: string | null;
  attachments: unknown;
  position?: unknown;
  client_metadata?: unknown;
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

/** Validate the privileged database projection before exposing any of it. */
function isBrainRow(value: unknown): value is BrainRow {
  const row = jsonRecord(value);
  if (!row) return false;
  return typeof row.id === "string" && row.id.length > 0 &&
    (row.author_id === null || typeof row.author_id === "string") &&
    typeof row.title === "string" && typeof row.category === "string" &&
    typeof row.description === "string" && isNullableString(row.root_node_id) &&
    typeof row.is_public === "boolean" && typeof row.is_favorite === "boolean" &&
    isNullableString(row.repo_status) && isNullableString(row.active_branch) &&
    typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at));
}

function isBrainNodeRow(value: unknown, brainId: string): value is BrainNodeRow {
  const row = jsonRecord(value);
  return row !== null && typeof row.id === "string" && row.id.length > 0 &&
    row.brain_id === brainId && (row.node_type === "question" || row.node_type === "outcome");
}

function isBrainDetail(brain: unknown, nodes: unknown, brainId: string): boolean {
  if (!isBrainRow(brain) || brain.id !== brainId || !Array.isArray(nodes)) return false;
  const nodeIds = new Set<string>();
  return nodes.every((node) => {
    if (!isBrainNodeRow(node, brainId) || nodeIds.has(node.id)) return false;
    nodeIds.add(node.id);
    return true;
  });
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === "string")
    ? value as string[]
    : undefined;
}

function toClientBrain(row: BrainRow & { client_metadata?: unknown }, cloudRevision?: number) {
  const metadata = jsonRecord(row.client_metadata) ?? {};
  const brainType = ["knowledge", "method", "project", "decision"].includes(String(metadata.brain_type))
    ? metadata.brain_type
    : undefined;
  const sourceRefs = Array.isArray(metadata.source_refs)
    ? metadata.source_refs.filter((item): item is { type: "post" | "brain" | "url"; id: string; label?: string } => {
        const value = jsonRecord(item);
        return Boolean(value &&
          ["post", "brain", "url"].includes(String(value.type)) &&
          typeof value.id === "string" &&
          (value.label === undefined || typeof value.label === "string"));
      })
    : undefined;
  const contributors = Array.isArray(metadata.contributors)
    ? metadata.contributors.filter((item): item is { name: string; role?: string } => {
        const value = jsonRecord(item);
        return Boolean(value && typeof value.name === "string" &&
          (value.role === undefined || typeof value.role === "string"));
      })
    : undefined;
  const summary = typeof metadata.summary === "string" ? metadata.summary : undefined;
  const tags = stringArray(metadata.tags);
  const relatedBrainIds = stringArray(metadata.related_brain_ids);
  return {
    id: row.id,
    authorId: row.author_id,
    title: row.title,
    category: row.category,
    description: row.description,
    root_node_id: row.root_node_id,
    repo_status: row.repo_status,
    active_branch: row.active_branch,
    isFavorite: row.is_favorite,
    createdAt: new Date(row.created_at).getTime(),
    created_at: new Date(row.created_at).getTime(),
    isPublic: row.is_public,
    ...(brainType ? { brain_type: brainType } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(tags ? { tags } : {}),
    ...(relatedBrainIds ? { related_brain_ids: relatedBrainIds } : {}),
    ...(sourceRefs ? { source_refs: sourceRefs } : {}),
    ...(contributors ? { contributors } : {}),
    ...(cloudRevision !== undefined ? { cloudRevision } : {}),
  };
}

function toClientNode(row: BrainNodeRow & { position?: unknown; client_metadata?: unknown }, includeAttachments = false) {
  const metadata = jsonRecord(row.client_metadata) ?? {};
  const position = jsonRecord(row.position);
  const skillRef = jsonRecord(metadata.skillRef);
  const habitNote = jsonRecord(metadata.habitNote);
  return {
    id: row.id,
    brain_id: row.brain_id,
    node_type: row.node_type,
    question_text: row.question_text ?? undefined,
    result_text: row.result_text ?? undefined,
    next_steps: row.next_steps ?? undefined,
    if_true_node_id: row.if_true_node_id ?? null,
    if_false_node_id: row.if_false_node_id ?? null,
    // Inline attachment payloads can contain private data URLs or embedded files.
    // Only the owning account receives them; public readers need a separately
    // authorized signed-media path before any attachment can be exposed.
    attachments: includeAttachments && Array.isArray(row.attachments) ? row.attachments : [],
    ...(position ? { position } : {}),
    ...(typeof metadata.branch_id === "string" ? { branch_id: metadata.branch_id } : {}),
    ...(typeof metadata.forked_from_node_id === "string" ? { forked_from_node_id: metadata.forked_from_node_id } : {}),
    ...(skillRef ? { skillRef } : {}),
    ...(habitNote ? { habitNote } : {}),
  };
}

/** List public brains, or the signed-in user's own brains with ?mine=true. */
router.get("/brains", optionalAuth, async (req, res) => {
  const parsed = ListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.json({ brains: [], hasMore: false, source: "degraded" });
    return;
  }

  const { limit, offset, mine } = parsed.data;
  const filters: Record<string, string> = {};
  let mappedOwner: string | null = null;
  if (mine) {
    if (!req.auth) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    try {
      const mapped = await lookupMappedIdentity(req.auth.uid);
      if (!mapped) { res.status(403).json({ error: "Identity mapping required" }); return; }
      mappedOwner = mapped;
      filters.author_id = `eq.${mapped}`;
    } catch {
      res.status(503).json({ error: "Identity service unavailable" }); return;
    }
  } else {
    filters.is_public = "eq.true";
  }

  try {
    const rows = await supabase.get<BrainRow>("brains", {
      filters,
      order: { column: "created_at", ascending: false },
      limit: limit + 1,
      offset,
    });
    // This query uses a privileged client; never trust a malformed upstream
    // result to have obeyed the requested visibility/owner filter.
    if (!Array.isArray(rows) || rows.some(row => !isBrainRow(row) ||
      (mine
        ? typeof row.author_id !== "string" || row.author_id.toLowerCase() !== mappedOwner?.toLowerCase()
        : row.is_public !== true))) {
      res.set("Cache-Control", "no-store").status(502).json({ error: "Brains unavailable" }); return;
    }
    res.set("Cache-Control", "no-store").json({
      brains: rows.slice(0, limit).map(toClientBrain),
      hasMore: rows.length > limit,
      source: "supabase",
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Brains unavailable" });
      return;
    }
    throw error;
  }
});

/** Fetch a single brain with all of its nodes. Public brains are readable by
 *  anyone; private brains only by their author. */
router.get("/brains/:id", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, optionalAuth, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    res.status(400).json({ error: "Invalid brain id" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Brains not configured" });
    return;
  }
  try {
    // After the CAS feature is explicitly enabled, use its matching detail
    // projection so rich metadata and the confirmed cloud revision survive
    // reload. The database function repeats the public/owner predicate.
    if (CONTENT_RELEASE_GATES.brainSnapshotCas && config.features.brainSnapshotCasEnabled) {
      const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
        select: "enabled",
        filters: { name: "eq.brain_snapshot_cas_v1" },
      });
      if (flag?.enabled === true) {
        let mappedOwner: string | null = null;
        if (req.auth) {
          try { mappedOwner = await lookupMappedIdentity(req.auth.uid); }
          catch { res.status(503).json({ error: "Identity service unavailable" }); return; }
          if (!mappedOwner) {
            res.status(403).json({ error: "Authenticated account identity is invalid" });
            return;
          }
        }
        type DetailV3 = {
          brain: BrainRow & { client_metadata?: unknown };
          nodes: Array<BrainNodeRow & { position?: unknown; client_metadata?: unknown }>;
          sync: { revision: number };
        };
        const versioned = await supabase.rpc<DetailV3 | null>("read_brain_detail_v3", {
          p_id: id,
          p_uid: mappedOwner,
        });
        if (!versioned) { res.status(404).json({ error: "Brain not found" }); return; }
        if (!isBrainDetail(versioned.brain, versioned.nodes, id) ||
            !versioned.sync || !Number.isSafeInteger(versioned.sync.revision) ||
            versioned.sync.revision < 0) {
          res.status(502).json({ error: "Brain unavailable" }); return;
        }
        const viewerIsOwner = Boolean(
          mappedOwner &&
          typeof versioned.brain.author_id === "string" &&
          versioned.brain.author_id.toLowerCase() === mappedOwner.toLowerCase(),
        );
        if (versioned.brain.is_public !== true && !viewerIsOwner) {
          res.status(404).json({ error: "Brain not found" });
          return;
        }
        res.json({
          brain: toClientBrain(versioned.brain, versioned.sync.revision),
          nodes: versioned.nodes.map(node => toClientNode(node, viewerIsOwner)),
          source: "supabase",
        });
        return;
      }
    }

    // One SQL statement returns an authorized brain and its nodes from the
    // same snapshot; separate service-role reads could cross a privacy change.
    // Resolve the viewer first so an owner's public Brain can retain owner-only
    // attachments without exposing those payloads to other public readers.
    type Detail = { brain: BrainRow; nodes: BrainNodeRow[] };
    let mappedOwner: string | null = null;
    if (req.auth) {
      try { mappedOwner = await lookupMappedIdentity(req.auth.uid); }
      catch { res.status(503).json({ error: "Identity service unavailable" }); return; }
      if (!mappedOwner) {
        res.status(403).json({ error: "Authenticated account identity is invalid" });
        return;
      }
    }
    const detail = await supabase.rpc<Detail | null>("read_brain_detail_v2", { p_id: id, p_uid: mappedOwner });
    if (!detail) { res.status(404).json({ error: "Brain not found" }); return; }
    if (!isBrainDetail(detail.brain, detail.nodes, id)) {
      res.status(502).json({ error: "Brain unavailable" });
      return;
    }
    const viewerIsOwner = Boolean(
      mappedOwner &&
      typeof detail.brain.author_id === "string" &&
      detail.brain.author_id.toLowerCase() === mappedOwner.toLowerCase(),
    );
    if (detail.brain.is_public !== true && !viewerIsOwner) {
      res.status(404).json({ error: "Brain not found" });
      return;
    }
    res.json({
      brain: toClientBrain(detail.brain),
      nodes: detail.nodes.map(node => toClientNode(node, viewerIsOwner)),
      source: "supabase",
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Brain unavailable" });
      return;
    }
    throw error;
  }
});

/** Read the current owner-only CAS revision before a cloud save. */
router.get("/brains/:id/sync-state", requireAuth, requireMappedIdentity, brainSnapshotFeatureGate, async (req, res) => {
  const parsed = BrainIdSchema.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid Brain ID.", code: "INVALID_BRAIN_ID" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Brain storage is not configured.", code: "BRAIN_SNAPSHOT_UNAVAILABLE" });
    return;
  }
  try {
    const result = await supabase.rpc<{ exists: boolean; brainId: string; revision: number }>(
      "read_brain_sync_state_v1",
      { p_actor_id: req.mappedUserId!, p_brain_id: parsed.data },
    );
    if (!result || result.brainId !== parsed.data || typeof result.exists !== "boolean" ||
        !Number.isSafeInteger(result.revision) || result.revision < 0) {
      res.status(502).json({ error: "Brain sync state unavailable.", code: "BRAIN_SNAPSHOT_UNAVAILABLE" });
      return;
    }
    res.json(result);
  } catch (error) {
    failBrainSnapshot(res, error, "Brain sync state unavailable.", true);
  }
});

/** Owner-only, revision-checked save for a full private Brain snapshot. */
router.put("/brains/:id/snapshot", requireAuth, requireMappedIdentity, requireRecentAuthentication, brainSnapshotFeatureGate, async (req, res) => {
  const brainId = BrainIdSchema.safeParse(req.params.id);
  const parsed = SaveBrainSnapshotSchema.safeParse(req.body);
  if (!brainId.success || !parsed.success || parsed.data.brain.id !== brainId.data ||
      parsed.data.nodes.some((node) => node.brain_id !== brainId.data)) {
    res.status(400).json({ error: "Invalid Brain snapshot request.", code: "INVALID_BRAIN_SNAPSHOT" });
    return;
  }
  if (parsed.data.nodes.some((node) => (node.attachments?.length ?? 0) > 0)) {
    res.status(409).json({
      error: "This Brain contains attachments. Secure private media sync is required before cloud sharing.",
      code: "BRAIN_SNAPSHOT_ATTACHMENTS_UNAVAILABLE",
    });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Brain storage is not configured.", code: "BRAIN_SNAPSHOT_UNAVAILABLE" });
    return;
  }
  try {
    const result = await supabase.rpc<{ brainId: string; revision: number; nodeCount: number; replayed: boolean }>(
      "save_brain_snapshot_v1",
      {
        p_actor_id: req.mappedUserId!,
        p_expected_revision: parsed.data.expectedRevision,
        p_operation_id: parsed.data.operationId,
        p_brain: parsed.data.brain,
        p_nodes: parsed.data.nodes,
      },
    );
    if (!result || result.brainId !== brainId.data || !Number.isSafeInteger(result.revision) ||
        result.revision < 1 || result.nodeCount !== parsed.data.nodes.length ||
        typeof result.replayed !== "boolean") {
      res.status(502).json({ error: "Brain save result could not be verified.", code: "BRAIN_SNAPSHOT_UNAVAILABLE" });
      return;
    }
    res.status(200).json(result);
  } catch (error) {
    failBrainSnapshot(res, error, "Brain snapshot could not be saved.");
  }
});

/** The legacy full-snapshot writer cannot detect concurrent edits or retain
 * all rich fields. Never invoke it from this mounted API, even if the RPC is
 * present and the caller has an identity mapping. */
router.post("/brains", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: "Cloud brain saving temporarily unavailable" });
});

/** Delete a brain (author only). Cascades to nodes via the schema. */
router.delete("/brains/:id", requireAuth, requireRecentAuthentication, requireMappedIdentity, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    res.status(400).json({ error: "Invalid brain id" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Brains not configured" });
    return;
  }
  try {
    const existing = await supabase.getOne<BrainRow>("brains", {
      filters: { id: `eq.${id}` },
    });
    if (!existing) {
      res.status(404).json({ error: "Brain not found" });
      return;
    }
    if (existing.author_id !== req.mappedUserId) {
      res.status(403).json({ error: "You do not own this brain" });
      return;
    }
    // Keep the ownership predicate on the actual write as well as the probe.
    const deletedIds = await supabase.deleteMatchingIds("brains", { id: existing.id, author_id: req.mappedUserId! });
    if (!deletedIds.includes(existing.id)) {
      res.status(404).json({ error: "Brain not found" });
      return;
    }
    res.status(204).end();
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Could not delete brain" });
      return;
    }
    throw error;
  }
});

export default router;
