import type { Request, Response, NextFunction } from "express";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { mappedUserId?: string } }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Supabase Auth already returns the UUID stored in auth.users. This helper
 * keeps older route call-sites source-compatible without querying or
 * translating a second identity mapping table. */
export async function lookupMappedIdentity(subject: string): Promise<string | null> {
  return UUID_PATTERN.test(subject) ? subject : null;
}

export function mappedIdentity(unmappedStatus: 401 | 403 = 403) {
  return function requireCanonicalIdentity(req: Request, res: Response, next: NextFunction): void {
    const uid = req.auth?.uid;
    if (!uid || !UUID_PATTERN.test(uid)) {
      res.status(unmappedStatus).json({ error: "Authenticated Supabase user required" });
      return;
    }
    req.mappedUserId = uid;
    next();
  };
}

export const requireMappedIdentity = mappedIdentity();