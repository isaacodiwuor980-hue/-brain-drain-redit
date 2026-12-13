import type { Request, Response, NextFunction } from "express";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Supabase Auth user IDs are already the canonical application UUID.
 * There is no Firebase subject and no secondary identity table in this model.
 */
export async function lookupMappedIdentity(subject: string): Promise<string | null> {
  return UUID_PATTERN.test(subject) ? subject.toLowerCase() : null;
}

export function mappedIdentity(unmappedStatus: 401 | 403 = 403) {
  return function requireIdentity(req: Request, res: Response, next: NextFunction): void {
    const uid = req.auth?.uid;
    if (!uid) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!UUID_PATTERN.test(uid)) {
      res.status(unmappedStatus).json({ error: "Authenticated account identity is invalid" });
      return;
    }
    req.mappedUserId = uid.toLowerCase();
    next();
  };
}

export const requireMappedIdentity = mappedIdentity();
