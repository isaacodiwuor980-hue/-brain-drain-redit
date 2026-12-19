import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { metrics } from "../lib/latency-metrics";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
router.use("/onboarding", requireAuth, requireMappedIdentity);

const STEP = z.enum(["profile", "interests", "personality", "experts", "done"]);
const Scratch = z.record(z.string(), z.unknown()).default({});
const AdvanceBody = z.object({
  expectedRevision: z.number().int().min(0),
  operationId: z.string().uuid(),
  scratch: Scratch,
}).strict();

interface OnboardingRow {
  user_id: string;
  current_step: "profile" | "interests" | "personality" | "experts" | "done";
  profile_completed_at: string | null;
  interests_completed_at: string | null;
  personality_completed_at: string | null;
  experts_completed_at: string | null;
  completed_at: string | null;
  scratch: Record<string, unknown>;
  revision: number;
  replayed?: boolean;
}

function publicState(row: OnboardingRow) {
  return {
    currentStep: row.current_step,
    profileCompletedAt: row.profile_completed_at,
    interestsCompletedAt: row.interests_completed_at,
    personalityCompletedAt: row.personality_completed_at,
    expertsCompletedAt: row.experts_completed_at,
    completedAt: row.completed_at,
    scratch: row.scratch ?? {},
    revision: Number(row.revision ?? 0),
  };
}

function databaseErrorCode(error: unknown): string {
  if (!(error instanceof SupabaseError)) return "";
  const body = error.body;
  if (body && typeof body === "object") {
    const code = (body as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      if (typeof parsed.code === "string") return parsed.code;
    } catch {
      // Never surface raw database error details.
    }
  }
  return "";
}

function isRevisionConflict(error: unknown): boolean {
  return databaseErrorCode(error) === "40001" ||
    (error instanceof SupabaseError && error.message.toLowerCase().includes("revision conflict"));
}

router.get("/onboarding", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const row = await supabase.getOne<OnboardingRow>("onboarding", {
      filters: { user_id: `eq.${req.mappedUserId}` },
      select: "user_id,current_step,profile_completed_at,interests_completed_at,personality_completed_at,experts_completed_at,completed_at,scratch,revision",
    });

    if (row && row.user_id !== req.mappedUserId) {
      res.status(502).json({ error: "Onboarding owner could not be verified" });
      return;
    }
    res.json(row ? publicState(row) : {
      currentStep: "profile",
      profileCompletedAt: null,
      interestsCompletedAt: null,
      personalityCompletedAt: null,
      expertsCompletedAt: null,
      completedAt: null,
      scratch: {},
      revision: 0,
    });
  } catch {
    res.status(502).json({ error: "Could not load onboarding state" });
  }
});

router.post("/onboarding/start", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const row = await supabase.rpc<OnboardingRow>("start_onboarding_v1", {
      p_user_id: req.mappedUserId!,
    });
    if (!row || row.user_id !== req.mappedUserId) {
      res.status(502).json({ error: "Could not confirm onboarding start" });
      return;
    }
    // E6: server-observed outcome counter (aggregate only — see
    // lib/latency-metrics.ts; no per-user vectors).
    metrics.increment("onboarding.started");
    res.json({ ok: true, existed: row.revision > 0 || row.current_step !== "profile", ...publicState(row) });
  } catch {
    res.status(502).json({ error: "Could not start onboarding" });
  }
});

router.patch("/onboarding/step/:step", async (req, res) => {
  const step = STEP.safeParse(req.params.step);
  const parsed = AdvanceBody.safeParse(req.body);
  if (!step.success || !parsed.success || step.data === "profile") {
    res.status(400).json({ error: "Invalid onboarding step update" });
    return;
  }

  try {
    const row = await supabase.rpc<OnboardingRow>("advance_onboarding_v2", {
      p_user_id: req.mappedUserId!,
      p_expected_revision: parsed.data.expectedRevision,
      p_next_step: step.data,
      p_scratch: parsed.data.scratch,
      p_operation_id: parsed.data.operationId,
    });
    if (!row || row.user_id !== req.mappedUserId || row.current_step !== step.data) {
      res.status(502).json({ error: "Onboarding update could not be confirmed" });
      return;
    }
    // E6: aggregate completion counter (replays must not double-count).
    if (row.completed_at && row.replayed !== true) metrics.increment("onboarding.completed");
    res.json({ ok: true, replayed: row.replayed === true, ...publicState(row) });
  } catch (error) {
    if (isRevisionConflict(error)) {
      res.status(409).json({
        error: "Onboarding changed in another session. Reload the latest state before continuing.",
        code: "ONBOARDING_REVISION_CONFLICT",
      });
      return;
    }
    if (databaseErrorCode(error) === "23505") {
      res.status(409).json({
        error: "This onboarding operation ID was already used for different data.",
        code: "ONBOARDING_OPERATION_CONFLICT",
      });
      return;
    }
    if (error instanceof SupabaseError && error.status === 400) {
      res.status(400).json({ error: "Invalid onboarding transition or step data" });
      return;
    }
    res.status(502).json({ error: "Onboarding updates are temporarily unavailable" });
  }
});

export default router;
