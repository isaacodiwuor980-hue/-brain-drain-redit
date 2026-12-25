/**
 * Profile labels. A person can always read their own; showing them to others
 * needs their opt-in and the source release gate.
 */
import { createHash } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { canonicalDomain, domainLabel, socialStyleLabel, type DomainLabel, type EvidenceEvent } from "../../../lib/expertise/labels";
import { supabase, SupabaseError } from "../lib/supabase";
import { getAllRows } from "../lib/supabase-pages";
import { isAdminAuth } from "../lib/admin";
import { PUBLIC_LABELS_RELEASE_APPROVED } from "../lib/label-release";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";

const router: IRouter = Router();
const UUID = z.string().uuid();

async function expertSeeds(): Promise<Map<string, Set<string>>> {
  const rows = await getAllRows<{ user_id: string; expertise_tags: string[] | null }>("experts", {
    select: "user_id,expertise_tags", filters: { credential_status: "eq.verified" }, order: { column: "id" },
  });
  const seeds = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const tag of row.expertise_tags ?? []) {
      const key = canonicalDomain(tag);
      seeds.set(key, (seeds.get(key) ?? new Set()).add(row.user_id));
    }
  }
  return seeds;
}

interface EvidenceRow {
  user_id: string; domain_key: string; source_id: string; event_type: EvidenceEvent["type"];
  verification_method: EvidenceEvent["method"]; verified_by: string | null;
  resolution: EvidenceEvent["resolution"]; prediction_probability: number | null;
  resolved_outcome: number | null; created_at: string; resolved_at: string | null;
}

async function expertiseFor(userId: string, now = Date.now()): Promise<DomainLabel[]> {
  const own = await getAllRows<{ domain_key: string }>("tsrg_domain_evidence_events", {
    select: "domain_key", filters: { user_id: `eq.${userId}` }, order: { column: "id" },
  });
  // Stored keys may use different spellings of one field; read them together.
  const keys = [...new Set(own.map((r) => r.domain_key))];
  const domains = [...new Set(keys.map(canonicalDomain))].sort().slice(0, 20);
  if (!domains.length) return [];
  const seeds = await expertSeeds();
  const labels: DomainLabel[] = [];
  for (const domain of domains) {
    const rows = await getAllRows<EvidenceRow>("tsrg_domain_evidence_events", {
      select: "user_id,domain_key,source_id,event_type,verification_method,verified_by,resolution,prediction_probability,resolved_outcome,created_at,resolved_at",
      filters: { domain_key: `in.(${keys.filter((k) => canonicalDomain(k) === domain).map((k) => `"${k}"`).join(",")})` }, order: { column: "id" },
    });
    const events = rows.map((r): EvidenceEvent => ({
      userId: r.user_id, domain: r.domain_key, sourceId: r.source_id, type: r.event_type, method: r.verification_method,
      verifiedBy: r.verified_by, resolution: r.resolution,
      probability: r.prediction_probability === null ? null : Number(r.prediction_probability),
      outcome: r.resolved_outcome === null ? null : Number(r.resolved_outcome),
      at: Date.parse(r.resolved_at ?? r.created_at),
    }));
    const label = domainLabel(userId, domain, events, seeds.get(domain) ?? new Set(), now);
    if (label) labels.push(label);
  }
  return labels;
}

async function socialStyleFor(userId: string) {
  const row = await supabase.getOne<{ extraversion: string | number }>("personality_results", {
    select: "extraversion", filters: { user_id: `eq.${userId}` }, order: { column: "created_at", ascending: false },
  });
  return socialStyleLabel(row ? Number(row.extraversion) : null);
}

async function settingsFor(userId: string) {
  const row = await supabase.getOne<{ show_expertise: boolean; show_social_style: boolean }>("profile_label_settings", {
    select: "show_expertise,show_social_style", filters: { user_id: `eq.${userId}` },
  });
  return { showExpertise: row?.show_expertise === true, showSocialStyle: row?.show_social_style === true };
}

function fail(req: Request, res: Response, error: unknown) {
  if (!(error instanceof SupabaseError)) throw error;
  if (error.status === 409) { res.status(409).json({ error: "Already recorded" }); return; }
  req.log?.error?.({ status: error.status }, "Labels request failed");
  res.status(503).json({ error: "Labels are unavailable" });
}

const noStore = (_req: Request, res: Response, next: () => void) => { res.setHeader("Cache-Control", "no-store"); next(); };
const configured = (_req: Request, res: Response, next: () => void) => {
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Storage not configured" }); return; }
  next();
};

router.get("/me/labels", noStore, requireAuth, requireMappedIdentity, configured, async (req, res) => {
  try {
    const userId = req.mappedUserId!;
    const [expertise, socialStyle, visibility] = await Promise.all([expertiseFor(userId), socialStyleFor(userId), settingsFor(userId)]);
    res.json({ expertise, socialStyle, visibility });
  } catch (error) { fail(req, res, error); }
});

const Visibility = z.object({ showExpertise: z.boolean(), showSocialStyle: z.boolean() }).strict();
router.put("/me/labels/visibility", noStore, requireAuth, requireMappedIdentity, configured, async (req, res) => {
  const body = Visibility.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid visibility" }); return; }
  try {
    await supabase.rpc("set_profile_label_settings_v1", {
      p_user_id: req.mappedUserId, p_show_expertise: body.data.showExpertise, p_show_social_style: body.data.showSocialStyle,
    });
    res.json(body.data);
  } catch (error) { fail(req, res, error); }
});

router.get("/profiles/:userId/labels", noStore, (_req, res, next) => {
  if (!PUBLIC_LABELS_RELEASE_APPROVED) { res.status(404).json({ error: "Profile labels are disabled", code: "FEATURE_DISABLED" }); return; }
  next();
}, requireAuth, requireMappedIdentity, configured, async (req, res) => {
  const target = UUID.safeParse(req.params.userId);
  if (!target.success) { res.status(400).json({ error: "Invalid user id" }); return; }
  try {
    const viewer = req.mappedUserId!;
    const [profile, blocked] = await Promise.all([
      supabase.getOne<{ id: string }>("profiles", { select: "id", filters: { id: `eq.${target.data}`, is_discoverable: "eq.true" } }),
      supabase.getOne("user_blocks", {
        select: "blocker_id",
        filters: { or: `(and(blocker_id.eq.${viewer},blocked_id.eq.${target.data}),and(blocker_id.eq.${target.data},blocked_id.eq.${viewer}))` },
      }),
    ]);
    if (!profile || blocked) { res.status(404).json({ error: "Profile not found" }); return; }
    const show = await settingsFor(target.data);
    res.json({
      expertise: show.showExpertise ? await expertiseFor(target.data) : [],
      socialStyle: show.showSocialStyle ? await socialStyleFor(target.data) : null,
    });
  } catch (error) { fail(req, res, error); }
});

const Evidence = z.intersection(
  z.object({
    userId: z.string().uuid(),
    domain: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,79}$/),
    sourceId: z.string().min(1).max(200),
    sourceVersion: z.string().min(1).max(80),
    idempotencyKey: z.string().uuid(),
  }),
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("claim_resolution"), resolution: z.enum(["verified", "contested_unresolved", "debunked", "incorrect_honest"]) }),
    z.object({ type: z.literal("task_solution_verified"), rubricVersion: z.string().min(1).max(80), outcomeValue: z.number().min(0).max(1) }),
    z.object({ type: z.literal("correction_accepted") }),
  ]),
);

/** The only writer of expertise evidence: a verified expert in the domain, or an admin. */
router.post("/expertise/evidence", noStore, requireAuth, requireRecentAuthentication, requireMappedIdentity, configured, async (req, res) => {
  const body = Evidence.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid evidence" }); return; }
  const input = body.data;
  const verifier = req.mappedUserId!;
  if (input.userId.toLowerCase() === verifier) { res.status(403).json({ error: "You cannot verify yourself" }); return; }
  try {
    const admin = isAdminAuth(req.auth);
    if (!admin && !(await expertSeeds()).get(canonicalDomain(input.domain))?.has(verifier)) {
      res.status(403).json({ error: "Only a verified expert in this domain or an admin can record evidence" });
      return;
    }
    await supabase.insert("tsrg_domain_evidence_events", {
      user_id: input.userId,
      domain_key: canonicalDomain(input.domain),
      event_type: input.type,
      source_id: input.sourceId,
      source_version: input.sourceVersion,
      evidence_digest: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
      verification_method: admin ? "artifact_verified" : "human_adjudication",
      verified_by: verifier,
      resolution: input.type === "claim_resolution" ? input.resolution : null,
      rubric_version: input.type === "task_solution_verified" ? input.rubricVersion : null,
      outcome_value: input.type === "task_solution_verified" ? input.outcomeValue : null,
      idempotency_key: input.idempotencyKey,
    });
    res.status(201).json({ ok: true });
  } catch (error) { fail(req, res, error); }
});

export default router;
