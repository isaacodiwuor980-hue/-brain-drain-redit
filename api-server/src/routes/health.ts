import { Router, type IRouter } from "express";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import { checkRateLimitStore } from "../lib/rate-limit";

type Check = "ok" | "skipped" | "fail";
type ReadinessResponse = { status: "ready" | "not-ready"; checks: { server: "ok"; auth: Check; supabase: Check; redis: Check }; timestamp: string };

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Health", "ok");
  res.json({ status: "ok", uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

/** Check the active architecture: Supabase Auth, Postgres and shared Redis. */
router.get("/ready", async (_req, res) => {
  const production = config.isProduction;
  let authCheck: Check = config.supabase.isAuthConfigured ? "fail" : production ? "fail" : "skipped";
  let supabaseCheck: Check = config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";
  let redisCheck: Check = config.redis.url ? "fail" : production ? "fail" : "skipped";

  if (config.supabase.isAuthConfigured) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try {
      const authUrl = `${config.supabase.url.replace(/\/+$/, "")}/auth/v1/settings`;
      const response = await fetch(authUrl, { method: "GET", headers: { apikey: config.supabase.publishableKey, Accept: "application/json" }, signal: controller.signal });
      authCheck = response.ok ? "ok" : "fail";
    } catch { authCheck = "fail"; }
    finally { clearTimeout(timeout); }
  }

  if (config.redis.url) {
    try { redisCheck = (await checkRateLimitStore()) ? "ok" : "fail"; }
    catch { redisCheck = "fail"; }
  }

  if (config.supabase.isConfigured) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try { await supabase.get("topics", { limit: 1, signal: controller.signal }); supabaseCheck = "ok"; }
    catch { supabaseCheck = "fail"; }
    finally { clearTimeout(timeout); }
  }

  const ready = authCheck !== "fail" && supabaseCheck !== "fail" && redisCheck !== "fail";
  const data: ReadinessResponse = { status: ready ? "ready" : "not-ready", checks: { server: "ok", auth: authCheck, supabase: supabaseCheck, redis: redisCheck }, timestamp: new Date().toISOString() };
  res.setHeader("Cache-Control", "no-store");
  res.status(ready ? 200 : 503).json(data);
});

export default router;