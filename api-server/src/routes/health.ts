import { Router, type IRouter } from "express";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import { checkRateLimitStore } from "../lib/rate-limit";

type ReadinessResponse = {
  status: "ready" | "not-ready";
  checks: {
    server: "ok" | "fail";
    firebase: "ok" | "skipped" | "fail";
    supabase: "ok" | "skipped" | "fail";
    identityMap: "ok" | "skipped" | "fail";
    redis: "ok" | "skipped" | "fail";
  };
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
  });
});

/**
 * Readiness is stricter than liveness. It verifies configured cloud services,
 * the identity-map relation, and the shared Redis limiter dependency.
 */
router.get("/ready", async (_req, res) => {
  const production = config.isProduction;
  // Revocation checks call Identity Toolkit with this public Web API key.
  // A project ID alone is insufficient: a missing key would make every
  // otherwise-valid Firebase request fail at the provider boundary.
  const firebaseConfigured = Boolean(
    config.firebase.projectId &&
    typeof config.firebase.webApiKey === "string" &&
    config.firebase.webApiKey.trim().length >= 20
  );
  const firebaseCheck: "ok" | "skipped" | "fail" =
    firebaseConfigured ? "ok" : production ? "fail" : "skipped";
  let supabaseCheck: "ok" | "skipped" | "fail" =
    config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";
  let identityMapCheck: "ok" | "skipped" | "fail" =
    config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";
  let redisCheck: "ok" | "skipped" | "fail" =
    config.redis.url ? "fail" : production ? "fail" : "skipped";

  if (config.redis.url) {
    try {
      redisCheck = (await checkRateLimitStore()) ? "ok" : "fail";
    } catch {
      redisCheck = "fail";
    }
  }

  if (config.supabase.isConfigured) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try {
      await supabase.get("topics", { limit: 1, signal: controller.signal });
      supabaseCheck = "ok";
    } catch {
      supabaseCheck = "fail";
    } finally {
      clearTimeout(timeout);
    }

    const identityController = new AbortController();
    const identityTimeout = setTimeout(() => identityController.abort(), 2000);
    try {
      await supabase.get("user_identity_map", {
        select: "firebase_subject",
        limit: 1,
        signal: identityController.signal,
      });
      identityMapCheck = "ok";
    } catch {
      identityMapCheck = "fail";
    } finally {
      clearTimeout(identityTimeout);
    }
  }

  const serverCheck = "ok" as const;
  const ready =
    serverCheck === "ok" &&
    firebaseCheck !== "fail" &&
    supabaseCheck !== "fail" &&
    identityMapCheck !== "fail" &&
    redisCheck !== "fail";
  const data: ReadinessResponse = {
    status: ready ? "ready" : "not-ready",
    checks: {
      server: serverCheck,
      firebase: firebaseCheck,
      supabase: supabaseCheck,
      identityMap: identityMapCheck,
      redis: redisCheck,
    },
    timestamp: new Date().toISOString(),
  };
  res.setHeader("Cache-Control", "no-store");
  res.status(ready ? 200 : 503).json(data);
});

export default router;
