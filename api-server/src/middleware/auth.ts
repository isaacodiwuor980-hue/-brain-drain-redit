import type { NextFunction, Request, Response } from "express";
import {
  extractBearerToken,
  verifySupabaseToken,
  SupabaseAuthUpstreamError,
  SupabaseAuthConfigurationError,
  SupabaseAuthInvalidTokenError,
  type VerifiedAuth,
} from "../lib/supabase-auth";
import { logger } from "../lib/logger";

declare module "express-serve-static-core" {
  interface Request {
    auth?: VerifiedAuth;
    mappedUserId?: string;
  }
}

function classifyAuthError(error: unknown): "auth" | "upstream" | "config" {
  if (error instanceof SupabaseAuthUpstreamError) return "upstream";
  if (error instanceof SupabaseAuthConfigurationError) return "config";
  if (error instanceof SupabaseAuthInvalidTokenError) return "auth";
  return "auth";
}

function setNoStore(res: Response): void {
  if (typeof res.setHeader === "function") {
    res.setHeader("Cache-Control", "no-store");
  } else if (typeof res.set === "function") {
    res.set("Cache-Control", "no-store");
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    setNoStore(res);
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  try {
    req.auth = await verifySupabaseToken(token);
    next();
  } catch (error) {
    setNoStore(res);
    const kind = classifyAuthError(error);
    if (kind === "upstream") {
      logger.warn({ kind }, "Supabase Auth verification unavailable");
      res.status(502).json({ error: "Authentication service temporarily unavailable" });
      return;
    }
    if (kind === "config") {
      logger.error({ kind }, "Supabase Auth is misconfigured");
      res.status(500).json({ error: "Authentication misconfigured" });
      return;
    }
    res.status(401).json({ error: "Authentication required" });
  }
}

export async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  if (token) {
    try {
      req.auth = await verifySupabaseToken(token);
    } catch (error) {
      const kind = classifyAuthError(error);
      if (kind !== "auth") logger.warn({ kind }, "Optional Supabase Auth verification unavailable; proceeding anonymously");
    }
  }
  next();
}
