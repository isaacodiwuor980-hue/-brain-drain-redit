import type { NextFunction, Request, Response } from "express";
import {
  extractBearerToken,
  verifySupabaseToken,
  SupabaseAuthConfigError,
  SupabaseAuthUpstreamError,
  type VerifiedAuth,
} from "../lib/supabase-auth";
import { logger } from "../lib/logger";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: VerifiedAuth;
    }
  }
}

function classifyAuthError(err: unknown): "auth" | "upstream" | "config" {
  if (err instanceof SupabaseAuthUpstreamError) return "upstream";
  if (err instanceof SupabaseAuthConfigError) return "config";
  return "auth";
}

/** Requires a valid Supabase Auth access token. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req.headers.authorization);
  try {
    req.auth = await verifySupabaseToken(token);
    next();
  } catch (err) {
    const kind = classifyAuthError(err);
    if (kind === "upstream") {
      logger.warn({ kind }, "Supabase Auth verification unavailable");
      res.status(502).json({ error: "Authentication service temporarily unavailable" });
      return;
    }
    if (kind === "config") {
      logger.error({ kind }, "Supabase Auth is not configured");
      res.status(500).json({ error: "Authentication misconfigured" });
      return;
    }
    res.status(401).json({ error: "Authentication required" });
  }
}

/** Allows public reads; invalid optional tokens are treated as anonymous. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const token = extractBearerToken(req.headers.authorization);
  if (token) {
    try {
      req.auth = await verifySupabaseToken(token);
    } catch (err) {
      const kind = classifyAuthError(err);
      if (kind !== "auth") logger.warn({ kind }, "Optional Supabase Auth unavailable; proceeding anonymously");
    }
  }
  next();
}
