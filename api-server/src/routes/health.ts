import { Router, type IRouter } from "express";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";

type ReadinessResponse = {
  status: "ready" | "not-ready";
  checks: {
    server: "ok" | "fail";
    firebase: "ok" | "skipped" | "fail";
    supabase: "ok" | "skipped" | "fail";
    identityMap: "ok" | "skipped" | "fail";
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
    supabase: config.supabase.isConfigured ? "configured" : "not-configured",
    env: config.nodeEnv,
  });
});

/**
 * Readiness is intentionally stricter than liveness. In production, missing
 * cloud auth or database configuration is not a healthy deployment. This
 * check verifies dependency reachability and existence of the identity map;
 * it does NOT certify mapping coverage, RLS, every feature route, backups,
 * Storage, browser behavior or restore readiness.
 */
router.get("/ready", async (_req, res) => {
  const production = config.isProduction;
  const firebaseCheck: "ok" | "skipped" | "fail" =
    config.firebase.projectId ? "ok" : production ? "fail" : "skipped";
  let supabaseCheck: "ok" | "skipped" | "fail" =
    config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";
  let identityMapCheck: "ok" | "skipped" | "fail" =
    config.supabase.isConfigured ? "fail" : production ? "fail" : "skipped";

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
    identityMapCheck !== "fail";
  const data: ReadinessResponse = {
    status: ready ? "ready" : "not-ready",
    checks: {
      server: serverCheck,
      firebase: firebaseCheck,
      supabase: supabaseCheck,
      identityMap: identityMapCheck,
    },
    timestamp: new Date().toISOString(),
  };
  res.setHeader("Cache-Control", "no-store");
  res.status(ready ? 200 : 503).json(data);
});

export default router;
