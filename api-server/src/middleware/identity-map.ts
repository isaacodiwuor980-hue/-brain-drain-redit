import type { Request, Response, NextFunction } from "express";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { mappedUserId?: string } }
}

/**
 * Compatibility middleware while existing route handlers are consolidated.
 * Supabase Auth already provides the canonical auth.users UUID; no secondary
 * identity lookup or subject translation is valid or necessary.
 */
export function mappedIdentity(unmappedStatus: 401 | 403 = 403) {
  return function requireCanonicalIdentity(req: Request, res: Response, next: NextFunction): void {
    const uid = req.auth?.uid;
    if (!uid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uid)) {
      res.status(unmappedStatus).json({ error: "Authenticated Supabase user required" });
      return;
    }
    req.mappedUserId = uid;
    next();
  };
}

export const requireMappedIdentity = mappedIdentity();