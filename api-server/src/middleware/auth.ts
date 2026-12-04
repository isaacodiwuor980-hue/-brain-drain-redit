import type { NextFunction, Request, Response } from "express";
import {
  extractBearerToken, verifyFirebaseToken, FirebaseAuthUpstreamError,
  FirebaseAuthConfigurationError, type VerifiedAuth,
} from "../lib/firebase-auth";
import { logger } from "../lib/logger";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { auth?: VerifiedAuth } }
}

type AuthFailureKind = "auth" | "upstream" | "config";
function classifyAuthError(error: unknown): AuthFailureKind {
  if (error instanceof FirebaseAuthUpstreamError) return "upstream";
  if (error instanceof FirebaseAuthConfigurationError) return "config";
  // Token contents and messages are attacker-controlled; never classify by text.
  return "auth";
}

/** Requires a verified Firebase ID token. */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    req.auth = await verifyFirebaseToken(extractBearerToken(req.headers.authorization));
    next();
  } catch (error) {
    const kind = classifyAuthError(error);
    if (kind === "upstream") {
      logger.warn({ kind }, "Auth verification failed — Firebase key service unavailable");
      res.status(502).json({ error: "Authentication service temporarily unavailable" });
      return;
    }
    if (kind === "config") {
      logger.error({ kind }, "Auth verification failed — server misconfiguration");
      res.status(500).json({ error: "Authentication misconfigured" });
      return;
    }
    res.status(401).json({ error: "Authentication required" });
  }
}

/** Optional auth is for public reads; invalid or unavailable auth proceeds as a guest. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  if (token) {
    try { req.auth = await verifyFirebaseToken(token); }
    catch (error) {
      const kind = classifyAuthError(error);
      if (kind !== "auth") logger.warn({ kind }, "Optional Firebase auth failed — proceeding as guest");
    }
  }
  next();
}