import { Router, type IRouter } from "express";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import { checkRateLimitStore } from "../lib/rate-limit";

type ReadinessResponse = {
  status: "ready" | "not-ready";
  checks: { server: "ok" | "fail"; supabase: "ok" | "skipped" | "fail"; auth: "ok" | "skipped" | "fail"; redis: "ok" | "skipped" | "fail" };
  timestamp: string;
};

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Health", "ok");
  res.json({
    status: "ok",
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    supabase: config.supabase.isConfigured ? "configured" : "not-configured",
    env: config.nodeEnv,
  });
});

router.get("/ready", async (_req, res) => {
  const production = config.isProduction;
  let supabaseCheck: "ok" | "skipped" | "fail" = config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";
  const authCheck: "ok" | "skipped" | "fail" = config.supabase.isAuthConfigured ? "ok" : production ? "fail" : "skipped";
  let redisCheck: "ok" | "skipped" | "fail" = config.redis.url ? "fail" : production ? "fail" : "skipped";

  if (config.redis.url) {
    try { redisCheck = (await checkRateLimitStore()) ? "ok" : "fail"; }
    catch { redisCheck = "fail"; }
  }

  if (config.supabase.isConfigured) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try {
      await supabase.get("topics", { limit: 1, signal: controller.signal });
      supabaseCheck = "ok";
    } catch {
      supabaseCheck = "fail";
    } finally { clearTimeout(timeout); }
  }

  const checks = { server: "ok" as const, supabase: supabaseCheck, auth: authCheck, redis: redisCheck };
  const ready = Object.values(checks).every(value => value === "ok" || value === "skipped");
  const data: ReadinessResponse = { status: ready ? "ready" : "not-ready", checks, timestamp: new Date().toISOString() };
  res.setHeader("Cache-Control", "no-store");
  res.status(ready ? 200 : 503).json(data);
});

export default router;