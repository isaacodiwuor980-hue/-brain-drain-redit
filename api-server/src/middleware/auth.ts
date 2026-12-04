import type { NextFunction, Request, Response } from "express";
import { verifySupabaseAccessToken, SupabaseAuthError, type VerifiedAuth } from "../lib/supabase-auth";
import { logger } from "../lib/logger";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { auth?: VerifiedAuth }
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  return match ? match[1] : null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    req.auth = await verifySupabaseAccessToken(extractBearerToken(req.headers.authorization));
    next();
  } catch (error) {
    if (error instanceof SupabaseAuthError && error.status === 401) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    logger.warn({ kind: error instanceof SupabaseAuthError ? "upstream" : "verification" }, "Supabase access-token verification failed");
    res.status(503).json({ error: "Authentication service temporarily unavailable" });
  }
}

export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) { next(); return; }
  try {
    req.auth = await verifySupabaseAccessToken(token);
    next();
  } catch (error) {
    if (error instanceof SupabaseAuthError && error.status === 401) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    logger.warn({ kind: "upstream" }, "Optional Supabase token verification failed");
    res.status(503).json({ error: "Authentication service temporarily unavailable" });
  }
}