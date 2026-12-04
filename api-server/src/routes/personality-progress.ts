import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();

const ProgressSchema = z.object({
  answers: z.record(z.string().min(1).max(120), z.number().finite()),
  isCompleted: z.boolean(),
}).strict().refine(value => Object.keys(value.answers).length <= 200, "Too many answers");

interface ProgressRow { user_id: string; payload: { answers: Record<string, number>; isCompleted: boolean; updatedAt: number }; updated_at: string }

router.get("/personality-progress", requireAuth, async (req, res) => {
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Personality progress is unavailable" }); return; }
  try {
    const row = await supabase.getOne<ProgressRow>("personality_progress", {
      select: "user_id,payload,updated_at",
      filters: { user_id: "eq." + req.auth!.uid },
    });
    res.set("Cache-Control", "no-store").json(row?.payload ?? null);
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(503).json({ error: "Personality progress is unavailable" }); return; }
    throw error;
  }
});

router.put("/personality-progress", requireAuth, async (req, res) => {
  const parsed = ProgressSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid personality progress", details: parsed.error.flatten() }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Personality progress is unavailable" }); return; }
  const uid = req.auth!.uid;
  const payload = { answers: parsed.data.answers, isCompleted: parsed.data.isCompleted, updatedAt: Date.now() };
  try {
    try {
      await supabase.insert("personality_progress", { user_id: uid, payload, updated_at: new Date(payload.updatedAt).toISOString() });
    } catch (error) {
      if (!(error instanceof SupabaseError) || error.status !== 409) throw error;
      await supabase.update("personality_progress", { user_id: uid }, { payload, updated_at: new Date(payload.updatedAt).toISOString() });
    }
    const saved = await supabase.getOne<ProgressRow>("personality_progress", {
      select: "user_id,payload,updated_at",
      filters: { user_id: "eq." + uid },
    });
    if (!saved || saved.user_id !== uid) { res.status(503).json({ error: "Progress save could not be confirmed" }); return; }
    res.set("Cache-Control", "no-store").json(saved.payload);
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(503).json({ error: "Personality progress could not be saved" }); return; }
    throw error;
  }
});

export default router;