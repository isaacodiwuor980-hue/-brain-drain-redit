import { createHash, randomBytes } from "node:crypto";
import { config } from "./config";
import { supabase } from "./supabase";

const FIREBASE_SUBJECT_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_NEW_FIREBASE_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT_AUTH_AGE_SECONDS = 5 * 60;
const CLOCK_SKEW_MS = 5_000;

export interface NewFirebaseAccountEligibility {
  /** Creation time returned by Firebase Identity Toolkit, in milliseconds. */
  accountCreatedAt?: number;
  /** Signed Firebase auth_time claim, in Unix seconds. */
  authTime?: number;
}

/**
 * Only a recently created Firebase account with a recent signed-in session may
 * receive a new Supabase shadow identity. Existing/unmapped accounts must use
 * a separate ownership-proof process; a missing mapping is not proof of newness.
 */
export function isEligibleNewFirebaseAccount(
  eligibility: NewFirebaseAccountEligibility,
  now = Date.now(),
): boolean {
  const createdAt = eligibility.accountCreatedAt;
  const authTime = eligibility.authTime;
  const nowSeconds = Math.floor(now / 1000);

  return Number.isSafeInteger(createdAt) &&
    createdAt! > 0 &&
    createdAt! <= now + CLOCK_SKEW_MS &&
    now - createdAt! <= MAX_NEW_FIREBASE_ACCOUNT_AGE_MS &&
    Number.isSafeInteger(authTime) &&
    authTime! > 0 &&
    authTime! <= nowSeconds + Math.ceil(CLOCK_SKEW_MS / 1000) &&
    nowSeconds - authTime! <= MAX_RECENT_AUTH_AGE_SECONDS;
}

function identityEmail(firebaseSubject: string): string {
  const digest = createHash("sha256").update(firebaseSubject).digest("hex");
  return `firebase-${digest}@identity.braindrain.invalid`;
}

/**
 * Create (or recover after an uncertain response) the Supabase shadow Auth
 * user for a Firebase-authenticated subject, then ask the narrowly-scoped SQL
 * RPC to bind it. The caller MUST have verified the Firebase ID token first.
 *
 * The synthetic address is non-deliverable and derived only from the Firebase
 * subject. No Firebase email, display name, or client-supplied ID is trusted
 * for account linkage. The random password is never returned or persisted.
 */
export async function provisionFirebaseIdentity(
  firebaseSubject: string,
  eligibility: NewFirebaseAccountEligibility,
): Promise<string> {
  if (!FIREBASE_SUBJECT_PATTERN.test(firebaseSubject) ||
      !isEligibleNewFirebaseAccount(eligibility)) {
    throw new Error("Identity service unavailable");
  }
  if (!config.supabase.isConfigured) {
    throw new Error("Identity service unavailable");
  }

  const email = identityEmail(firebaseSubject);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;

  try {
    response = await fetch(
      `${config.supabase.url.replace(/\/+$/, "")}/auth/v1/admin/users`,
      {
        method: "POST",
        headers: {
          apikey: config.supabase.serviceRoleKey,
          Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          password: randomBytes(48).toString("base64url"),
          email_confirm: true,
          app_metadata: {
            brain_drain_identity: "firebase-v1",
            brain_drain_firebase_subject: firebaseSubject,
          },
        }),
        signal: controller.signal,
      },
    );
  } catch {
    throw new Error("Identity service unavailable");
  } finally {
    clearTimeout(timeout);
  }

  // 422 is expected only when a previous request created this deterministic
  // address but failed before the mapping RPC completed. The SQL RPC verifies
  // the protected app_metadata and refuses to link any unrelated account.
  if (!response.ok && response.status !== 422) {
    throw new Error("Identity service unavailable");
  }

  const mapped = await supabase.rpc<unknown>("provision_firebase_identity", {
    p_firebase_subject: firebaseSubject,
  });

  if (typeof mapped !== "string" || !UUID_PATTERN.test(mapped)) {
    throw new Error("Identity service unavailable");
  }
  return mapped;
}
