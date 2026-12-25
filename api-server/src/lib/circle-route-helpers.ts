import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { config } from "./config";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";
import { parseSupabaseErrorBody } from "./http-errors";
import { requireServerFeature } from "../middleware/server-feature-flag";

export const CircleIdSchema = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
export const UuidSchema = z.string().uuid();
export const UsernameSchema = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_]+$/);

export function requireSharedCircles(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedCircles || !config.features.sharedCommunitiesEnabled) {
    res.status(404).json({ error: "Shared Circles are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_communities_v1")(_req, res, next);
}

export function readIdempotencyKey(req: Request, res: Response): string | null {
  const header = req.header("idempotency-key")?.trim();
  const parsed = z.string().uuid().safeParse(header);
  if (!parsed.success) {
    res.status(400).json({ error: "Idempotency-Key UUID header required", code: "INVALID_IDEMPOTENCY_KEY" });
    return null;
  }
  return parsed.data.toLowerCase();
}

export function fingerprintPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

export function databaseErrorCode(error: unknown): string {
  return parseSupabaseErrorBody(error).code;
}
