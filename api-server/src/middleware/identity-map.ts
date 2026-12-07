import type { Request, Response, NextFunction } from "express";
import { supabase } from "../lib/supabase";
import { isEligibleNewFirebaseAccount, provisionFirebaseIdentity } from "../lib/identity-provisioning";
import { config } from "../lib/config";

// Call after requireAuth. Firebase subjects are not Supabase UUIDs.
// A recent Firebase account and auth_time are not ownership proof for a
// separate historical Supabase account. Keep auto-provisioning blocked at
// source level until a server-bound signup/link protocol and isolated account
// recovery tests are approved; setting an environment flag is not sufficient.
const IDENTITY_PROVISIONING_RELEASE_APPROVED = false;
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { mappedUserId?: string } }
}
/** Resolve only a trusted mapping. null means unmapped; errors mean unavailable. */
export async function lookupMappedIdentity(subject: string): Promise<string | null> {
  // Restrict the PostgREST filter to avoid injecting filter syntax.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(subject)) return null;
  if (!supabase.isConfigured()) throw new Error("Identity service unavailable");
  const result = await supabase.getOne<{ supabase_uid: string }>("user_identity_map", { select: "supabase_uid", filters: { firebase_subject: `eq.${subject}` } });
  return result && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.supabase_uid) ? result.supabase_uid : null;
}

export function mappedIdentity(unmappedStatus: 401 | 403 = 403) {
  return async function requireIdentity(req: Request, res: Response, next: NextFunction): Promise<void> {
    const subject = req.auth?.uid;
    if (!subject) { res.status(401).json({ error: "Authentication required" }); return; }
    try {
      let uid = await lookupMappedIdentity(subject);
      // Never infer a Supabase UUID from a Firebase UID. Existing mappings are
      // preferred; a verified first login receives a server-created shadow
      // Auth user and is linked by the restricted provisioning RPC.
      if (!uid && IDENTITY_PROVISIONING_RELEASE_APPROVED && config.features.identityProvisioningEnabled) {
        const eligibility = {
          accountCreatedAt: req.auth?.accountCreatedAt,
          authTime: req.auth?.authTime,
        };
        if (!isEligibleNewFirebaseAccount(eligibility)) {
          res.status(unmappedStatus).json({
            error: "Identity mapping required",
            code: "NEW_ACCOUNT_PROVISIONING_NOT_ELIGIBLE",
          });
          return;
        }
        uid = await provisionFirebaseIdentity(subject, eligibility);
      }
      if (!uid) { res.status(unmappedStatus).json({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" }); return; }
      req.mappedUserId = uid;
      next();
    } catch {
      // No identifier, token, query, or upstream body is logged.
      res.status(503).json({ error: "Identity service unavailable" });
    }
  };
}

export const requireMappedIdentity = mappedIdentity();
