import type { NextFunction, Request, Response } from "express";

/** Requires a recent Supabase Auth sign-in, using auth_time from a token
 * already validated by the Supabase Auth user endpoint. */
export function requireRecentAuthentication(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth?.uid) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const authTime = req.auth.authTime;
  const now = Math.floor(Date.now() / 1000);
  if (typeof authTime !== "number" || !Number.isSafeInteger(authTime) || authTime <= 0 || authTime > now || now - authTime > 300) {
    res.status(403).json({ error: "Recent sign-in required" });
    return;
  }
  next();
}