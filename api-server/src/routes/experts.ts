/**
 * api-server/src/routes/experts.ts — Expert directory + credential review.
 *
 * Flow:
 *   - Any authenticated user can submit an expert application (creates an
 *     experts row with credential_status='draft').
 *   - User submits credentials -> status becomes 'pending_review'.
 *   - Admin reviews -> status becomes 'verified' or 'rejected'.
 *   - Verified experts are public (is_public=true) and can be matched as
 *     mentors.
 *
 * Endpoints:
 *   POST   /api/experts                -- submit application (auth required)
 *   GET    /api/experts                -- list public verified experts (optional auth)
 *   GET    /api/experts/me             -- get my application status (auth required)
 *   POST   /api/experts/:id/submit     -- move draft -> pending_review (owner)
 *   POST   /api/experts/:id/verify     -- admin: verify or reject (admin only)
 */
import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod";
import { canonicalDomain, CREDENTIAL_DOMAINS } from "../../../lib/expertise/labels";
import { supabase, SupabaseError } from "../lib/supabase";
import { escapePostgRESTLikePattern } from "../lib/validators";
import { requireAuth, optionalAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { validateUuid } from "../lib/validators";

const router: IRouter = Router();
router.use("/experts", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

// Admin gate: in P1, admin emails are configured via env. Real RBAC can be
// added later via a profiles.is_admin column.
function getAdminEmails(): string[] {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isAdmin(email: string | undefined, emailVerified: boolean | undefined): boolean {
  if (!email || emailVerified !== true) return false;
  return getAdminEmails().includes(email.toLowerCase());
}

const SubmitApplicationSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  avatarUrl: z.string().url().max(2000).optional(),
  bio: z.string().trim().max(2000).optional(),
  expertise: z.string().trim().min(1).max(100),
  expertiseTags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  credentials: z.object({
    orcid: z.string().regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/, "Invalid ORCID").optional(),
    licenseState: z.string().max(20).optional(),
    licenseNumber: z.string().max(100).optional(),
    institution: z.string().max(200).optional(),
    title: z.string().max(100).optional(),
  }).default({}),
});

interface ExpertRow {
  id: string;
  user_id: string | null;
  display_name: string;
  avatar_url: string | null;
  bio: string;
  expertise: string;
  expertise_tags: string[];
  credential_status: string;
  credentials: Record<string, unknown>;
  is_public: boolean;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  created_at: string;
  updated_at: string;
}

interface ExistingExpertApplication {
  id: string;
  credential_status: string;
}

async function resolveExpertApplication(
  userId: string,
  existing: ExistingExpertApplication,
  input: z.infer<typeof SubmitApplicationSchema>,
): Promise<ExistingExpertApplication> {
  if (existing.credential_status !== "draft") return existing;

  const updated = await supabase.updateMatchingIds(
    "experts",
    { id: existing.id, user_id: userId, credential_status: "draft" },
    {
      display_name: input.displayName,
      avatar_url: input.avatarUrl || null,
      bio: input.bio || "",
      expertise: input.expertise,
      expertise_tags: input.expertiseTags,
      credentials: input.credentials,
      updated_at: new Date().toISOString(),
    },
  );
  if (updated.length === 1 && updated[0] === existing.id) {
    return { id: existing.id, credential_status: "draft" };
  }

  // Another request may have submitted the same draft while it was edited.
  // Read the authoritative status and never change a pending/verified record.
  const latest = await supabase.getOne<ExistingExpertApplication>("experts", {
    select: "id,credential_status",
    filters: { id: `eq.${existing.id}`, user_id: `eq.${userId}` },
  });
  if (!latest) throw new Error("Expert application could not be confirmed");
  if (latest.credential_status !== "draft") return latest;

  const retried = await supabase.updateMatchingIds(
    "experts",
    { id: existing.id, user_id: userId, credential_status: "draft" },
    {
      display_name: input.displayName,
      avatar_url: input.avatarUrl || null,
      bio: input.bio || "",
      expertise: input.expertise,
      expertise_tags: input.expertiseTags,
      credentials: input.credentials,
      updated_at: new Date().toISOString(),
    },
  );
  if (retried.length === 1 && retried[0] === existing.id) {
    return { id: existing.id, credential_status: "draft" };
  }
  throw new Error("Expert application changed while it was being saved. Refresh and retry.");
}

/**
 * POST /api/experts
 * Submit a new expert application. Creates a draft row owned by the
 * caller. The draft is private until the user submits it for review.
 */
router.post("/experts", requireAuth, requireMappedIdentity, async (req, res) => {
  const parsed = SubmitApplicationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid application", details: parsed.error.flatten() });
    return;
  }

  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Storage not configured" });
    return;
  }

  // One draft per user: check if there's an existing non-verified application.
  try {
    const input = parsed.data;
    const existing = await supabase.getOne<ExistingExpertApplication>("experts", {
      select: "id,credential_status",
      filters: {
        user_id: `eq.${req.mappedUserId!}`,
        credential_status: "in.(draft,pending_review,verified)",
      },
    });

    if (existing) {
      const resolved = await resolveExpertApplication(req.mappedUserId!, existing, input);
      res.status(200).json({
        ok: true,
        existing: true,
        id: resolved.id,
        status: resolved.credential_status,
      });
      return;
    }

    const id = randomUUID();
    const row = {
      id,
      user_id: req.mappedUserId!,
      display_name: input.displayName,
      avatar_url: input.avatarUrl || null,
      bio: input.bio || "",
      expertise: input.expertise,
      expertise_tags: input.expertiseTags,
      credential_status: "draft",
      credentials: input.credentials,
      is_public: false,
    };

    await supabase.insert("experts", row);
    res.status(201).json({ ok: true, existing: false, id, status: "draft" });
  } catch (error) {
    if (error instanceof SupabaseError) {
      // The partial unique index protects against two simultaneous requests.
      // Resolve a conflict to the winner's application instead of turning a
      // safe duplicate retry into a failed onboarding step.
      if (error.status === 409) {
        try {
          const existing = await supabase.getOne<ExistingExpertApplication>("experts", {
            select: "id,credential_status",
            filters: {
              user_id: `eq.${req.mappedUserId!}`,
              credential_status: "in.(draft,pending_review,verified)",
            },
          });
          if (existing) {
            const resolved = await resolveExpertApplication(req.mappedUserId!, existing, parsed.data);
            res.status(200).json({
              ok: true,
              existing: true,
              id: resolved.id,
              status: resolved.credential_status,
            });
            return;
          }
        } catch {
          // Preserve the safe generic failure below.
        }
      }
      req.log?.error?.({ status: error.status }, "Expert application failed");
      res.status(502).json({ error: "Storage unavailable" });
      return;
    }
    throw error;
  }
});

/**
 * GET /api/experts
 * List public (verified) experts. Optionally filter by expertise area.
 */
router.get("/experts", optionalAuth, async (req, res) => {
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Storage not configured" });
    return;
  }

  const filters: Record<string, string> = {
    is_public: "eq.true",
    credential_status: "eq.verified",
  };
  if (typeof req.query.expertise === "string") {
    const trimmed = req.query.expertise.trim();
    if (trimmed && trimmed.length <= 100) {
      filters.expertise = `ilike.${escapePostgRESTLikePattern(trimmed)}`;
    }
  }

  try {
    const rows = await supabase.get<ExpertRow>("experts", {
      select: "id,display_name,avatar_url,bio,expertise,expertise_tags,credential_status,is_public,reviewed_at,created_at",
      filters,
      order: { column: "created_at", ascending: false },
      limit: 50,
    });

    // The privileged upstream read is not proof by itself. Revalidate every
    // projected row and omit rows missing either public/verified predicate.
    const publicRows = rows.filter((row) => row.is_public === true && row.credential_status === "verified");
    res.json({
      experts: publicRows.map((r) => ({
        id: r.id,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        bio: r.bio,
        expertise: r.expertise,
        expertiseTags: r.expertise_tags,
        verifiedAt: r.reviewed_at,
        createdAt: r.created_at,
      })),
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Expert list failed");
      res.status(502).json({ error: "Storage unavailable" });
      return;
    }
    throw error;
  }
});

/**
 * GET /api/experts/me
 * Get the caller's expert application status (any status, private).
 */
router.get("/experts/me", requireAuth, requireMappedIdentity, async (req, res) => {
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Storage not configured" });
    return;
  }

  try {
    const row = await supabase.getOne<ExpertRow>("experts", {
      select: "id,user_id,display_name,avatar_url,bio,expertise,expertise_tags,credential_status,credentials,is_public,reviewed_by,reviewed_at,review_notes,created_at,updated_at",
      filters: { user_id: `eq.${req.mappedUserId!}` },
      order: { column: "created_at", ascending: false },
    });

    if (!row) {
      res.json(null);
      return;
    }

    if (row.user_id?.toLowerCase() !== req.mappedUserId!.toLowerCase()) {
      res.status(502).json({ error: "Storage unavailable" }); return;
    }
    res.json({
      id: row.id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      bio: row.bio,
      expertise: row.expertise,
      expertiseTags: row.expertise_tags,
      credentialStatus: row.credential_status,
      credentials: row.credentials,
      isPublic: row.is_public,
      reviewedAt: row.reviewed_at,
      reviewNotes: row.review_notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Expert self-fetch failed");
      res.status(502).json({ error: "Storage unavailable" });
      return;
    }
    throw error;
  }
});

/**
 * POST /api/experts/:id/submit
 * Move a draft application to pending_review. Owner only.
 */
router.post("/experts/:id/submit", requireAuth, requireMappedIdentity, async (req, res) => {
  // S-4 fix: validate :id as UUID before using it in PostgREST filters.
  // Without this, an attacker could inject PostgREST filter operators via
  // the URL (e.g. /experts/eq.foo/submit). Experts IDs are UUIDs.
  const rawId = validateUuid(req.params.id);
  if (!rawId) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const id = rawId.toLowerCase();
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Storage not configured" });
    return;
  }

  try {
    // Fetch + verify ownership in one go.
    const row = await supabase.getOne<{ user_id: string; credential_status: string }>("experts", {
      select: "user_id,credential_status",
      filters: { id: `eq.${id}` },
    });

    if (!row) {
      res.status(404).json({ error: "Application not found" });
      return;
    }
    if (row.user_id !== req.mappedUserId!) {
      res.status(403).json({ error: "Not your application" });
      return;
    }
    if (row.credential_status !== "draft") {
      res.status(409).json({ error: "Application already submitted", status: row.credential_status });
      return;
    }

    // Re-check owner and status in the write itself; a prior read can race.
    const updated = await supabase.updateMatchingIds(
      "experts",
      { id, user_id: req.mappedUserId!, credential_status: "draft" },
      { credential_status: "pending_review" },
    );
    if (updated.length !== 1 || updated[0] !== id) {
      res.status(409).json({ error: "Application changed; please refresh" });
      return;
    }
    res.json({ ok: true, status: "pending_review" });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Expert submit-for-review failed");
      res.status(502).json({ error: "Storage unavailable" });
      return;
    }
    throw error;
  }
});

const AdminReviewSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  notes: z.string().max(2000).optional(),
  /** Fields the reviewer actually checked. Verifying a person does not verify every tag they typed. */
  approvedTags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
});

/**
 * POST /api/experts/:id/verify
 * Admin-only: verify or reject a pending_review application.
 */
router.post("/experts/:id/verify", requireAuth, requireRecentAuthentication, requireMappedIdentity, async (req, res) => {
  // S-4 fix: validate :id as UUID (same rationale as /submit above).
  const rawId = validateUuid(req.params.id);
  if (!rawId) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const id = rawId.toLowerCase();
  if (!isAdmin(req.auth?.email, req.auth?.emailVerified)) {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const parsed = AdminReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid decision", details: parsed.error.flatten() });
    return;
  }

  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Storage not configured" });
    return;
  }

  try {
    let approved: string[] | null = null;
    if (parsed.data.decision === "verified") {
      const application = await supabase.getOne<{ expertise_tags: string[] | null }>("experts", {
        select: "expertise_tags", filters: { id: `eq.${id}` },
      });
      const requested = application?.expertise_tags ?? [];
      const listed = parsed.data.approvedTags && new Set(parsed.data.approvedTags.map(canonicalDomain));
      // Medicine, law and finance are granted only when the reviewer names them.
      approved = requested.filter((tag) =>
        listed ? listed.has(canonicalDomain(tag)) : !CREDENTIAL_DOMAINS.has(canonicalDomain(tag)));
    }
    const changes: Record<string, unknown> = {
      ...(approved ? { expertise_tags: approved } : {}),
      credential_status: parsed.data.decision,
      reviewed_by: req.mappedUserId!,
      reviewed_at: new Date().toISOString(),
      review_notes: parsed.data.notes || null,
      // Verified => public. Rejected => stay private.
      is_public: parsed.data.decision === "verified",
    };

    // Only a pending application may transition; distinguish a missed update
    // from success without leaking whether a private application exists.
    const updated = await supabase.updateMatchingIds("experts", { id, credential_status: "pending_review" }, changes);
    if (updated.length !== 1 || updated[0] !== id) {
      res.status(409).json({ error: "Application is not pending review" });
      return;
    }
    res.json({ ok: true, status: parsed.data.decision, ...(approved ? { approvedTags: approved } : {}) });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Expert admin review failed");
      res.status(502).json({ error: "Storage unavailable" });
      return;
    }
    throw error;
  }
});

export default router;
