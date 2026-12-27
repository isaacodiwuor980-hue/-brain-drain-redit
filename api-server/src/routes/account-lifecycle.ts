/**
 * W5 / PRIORITY_7 §1 / AUTHORIZATION_DATA_PATH_AUDIT §2.1:
 * Full cloud account export (`GET /api/me/export`) and server-authoritative
 * account erasure (`DELETE /api/me`).
 *
 * Fail-closed behind source interlock (`CONTENT_RELEASE_GATES.accountLifecycle`),
 * environment flag (`SUPABASE_ACCOUNT_LIFECYCLE_ENABLED`), and server feature
 * flag (`account_lifecycle_v1`). Enforces verified Auth session, mapped UUID,
 * recent sign-in (`requireRecentAuthentication`), typed deletion confirmation,
 * and idempotent RPC receipts before Storage + Supabase Auth deletion.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const DeleteAccountSchema = z.object({
  confirm: z.literal("DELETE MY ACCOUNT"),
  requestId: z.string().uuid(),
}).strict();

interface ErasureRpcResult {
  erased: boolean;
  replayed?: boolean;
  requestId: string;
  erasedAt: string;
  storagePaths?: Array<{ bucket: string; path: string }>;
  deletedCounts?: Record<string, number>;
}

function requireAccountLifecycle(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.accountLifecycle || !config.features.accountLifecycleEnabled) {
    res.status(404).json({ error: "Account lifecycle operations are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("account_lifecycle_v1")(req, res, next);
}

const LIFECYCLE_FETCH_TIMEOUT_MS = 10_000;

async function deleteSupabaseAuthUser(ownerId: string): Promise<boolean> {
  const baseUrl = config.supabase.url.replace(/\/+$/, "");
  if (!baseUrl || !config.supabase.serviceRoleKey) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIFECYCLE_FETCH_TIMEOUT_MS);
  let response: globalThis.Response | null = null;
  try {
    response = await fetch(`${baseUrl}/auth/v1/admin/users/${encodeURIComponent(ownerId)}`, {
      method: "DELETE",
      headers: {
        apikey: config.supabase.serviceRoleKey,
        Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
      },
      signal: controller.signal,
    });
    return response.ok || response.status === 404;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    await response?.body?.cancel?.().catch(() => undefined);
  }
}

async function purgeOwnedStorageObjects(
  storagePaths: Array<{ bucket: string; path: string }>,
  ownerId: string,
): Promise<boolean> {
  const baseUrl = config.supabase.url.replace(/\/+$/, "");
  if (!baseUrl || !config.supabase.serviceRoleKey) return false;
  const deduped = new Map<string, { bucket: string; path: string }>();
  for (const item of [
    ...storagePaths,
    { bucket: "profile-media", path: `${ownerId}/profile/avatar` },
    { bucket: "profile-media", path: `${ownerId}/profile/cover` },
  ]) {
    if (
      !item ||
      (item.bucket !== "stories-media" && item.bucket !== "profile-media") ||
      typeof item.path !== "string" ||
      !item.path.startsWith(`${ownerId}/`)
    ) {
      continue;
    }
    deduped.set(`${item.bucket}:${item.path}`, item);
  }
  for (const item of deduped.values()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIFECYCLE_FETCH_TIMEOUT_MS);
    let response: globalThis.Response | null = null;
    try {
      response = await fetch(
        `${baseUrl}/storage/v1/object/${item.bucket}/${item.path.split("/").map(encodeURIComponent).join("/")}`,
        {
          method: "DELETE",
          headers: {
            apikey: config.supabase.serviceRoleKey,
            Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
          },
          signal: controller.signal,
        },
      );
      if (!response.ok && response.status !== 404) {
        return false;
      }
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      await response?.body?.cancel?.().catch(() => undefined);
    }
  }
  return true;
}

router.get(
  "/me/export",
  requireAccountLifecycle,
  requireAuth,
  requireMappedIdentity,
  requireRecentAuthentication,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.mappedUserId!;
    try {
      const bundle = await supabase.rpc<Record<string, unknown>>("export_own_account_v1", {
        p_owner_id: ownerId,
      });
      if (!bundle || typeof bundle !== "object" || bundle.ownerId !== ownerId) {
        res.status(503).json({
          error: "Account export could not be verified",
          code: "ACCOUNT_EXPORT_UNAVAILABLE",
        });
        return;
      }
      res.json({ export: bundle, source: "supabase" });
    } catch (error) {
      const code = parseSupabaseErrorBody(error).code;
      if (code === "42501") {
        res.status(403).json({ error: "Account export denied", code: "ACCOUNT_EXPORT_FORBIDDEN" });
        return;
      }
      res.status(503).json({ error: "Account export is unavailable", code: "ACCOUNT_EXPORT_UNAVAILABLE" });
    }
  },
);

router.delete(
  "/me",
  requireAccountLifecycle,
  requireAuth,
  requireMappedIdentity,
  requireRecentAuthentication,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = DeleteAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Typed confirmation (\"DELETE MY ACCOUNT\") and requestId UUID are required.",
        code: "ACCOUNT_ERASURE_INVALID",
      });
      return;
    }

    const ownerId = req.mappedUserId!;
    try {
      const result = await supabase.rpc<ErasureRpcResult>("erase_own_account_v1", {
        p_owner_id: ownerId,
        p_request_id: parsed.data.requestId,
      });
      if (
        !result ||
        result.erased !== true ||
        result.requestId !== parsed.data.requestId ||
        typeof result.erasedAt !== "string"
      ) {
        res.status(503).json({
          error: "Account erasure could not be confirmed",
          code: "ACCOUNT_ERASURE_UNCONFIRMED",
        });
        return;
      }

      const storagePaths = Array.isArray(result.storagePaths) ? result.storagePaths : [];
      const storageOk = await purgeOwnedStorageObjects(storagePaths, ownerId);
      const authOk = await deleteSupabaseAuthUser(ownerId);
      if (!storageOk || !authOk) {
        res.status(503).json({
          error: "Database data was erased, but Auth or media cleanup could not be confirmed. Retry with the same requestId.",
          code: "ACCOUNT_ERASURE_INCOMPLETE",
        });
        return;
      }

      res.status(200).json({
        erased: true,
        replayed: result.replayed === true,
        requestId: result.requestId,
        erasedAt: result.erasedAt,
        deletedCounts: result.deletedCounts ?? {},
      });
    } catch (error) {
      const code = parseSupabaseErrorBody(error).code;
      if (code === "P0002") {
        res.status(404).json({ error: "Account not found", code: "ACCOUNT_NOT_FOUND" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid erasure request", code: "ACCOUNT_ERASURE_INVALID" });
        return;
      }
      res.status(503).json({
        error: "Account erasure could not be completed",
        code: "ACCOUNT_ERASURE_UNAVAILABLE",
      });
    }
  },
);

export default router;
