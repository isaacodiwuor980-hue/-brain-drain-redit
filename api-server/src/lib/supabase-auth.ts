import { config } from "./config";

export interface VerifiedAuth {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  photoURL?: string;
  authTime?: number;
}

export class SupabaseAuthUpstreamError extends Error {}
export class SupabaseAuthConfigError extends Error {}

interface SupabaseAuthUser {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

function readAuthTime(token: string): number | undefined {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { auth_time?: unknown };
    const value = payload.auth_time;
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Supabase Auth is the identity authority. The Auth /user endpoint validates
 * the presented access token; never trust a decoded JWT by itself.
 * This server-only request uses the configured service key as the API key and
 * the caller's access token as the bearer credential. The service key never
 * leaves this process.
 */
export async function verifySupabaseToken(token: string | undefined | null): Promise<VerifiedAuth> {
  if (!token) throw new Error("Missing authentication token");
  if (!config.supabase.url || !config.supabase.serviceRoleKey) {
    throw new SupabaseAuthConfigError("Supabase Auth is not configured");
  }

  let response: Response;
  try {
    response = await fetch(`${config.supabase.url.replace(/\\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: config.supabase.serviceRoleKey,
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(Math.min(config.supabase.timeoutMs || 8000, 8000)),
    });
  } catch {
    throw new SupabaseAuthUpstreamError("Supabase Auth is temporarily unavailable");
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error("Invalid or expired Supabase access token");
  }
  if (!response.ok) {
    throw new SupabaseAuthUpstreamError("Supabase Auth is temporarily unavailable");
  }

  let user: SupabaseAuthUser;
  try {
    user = await response.json() as SupabaseAuthUser;
  } catch {
    throw new SupabaseAuthUpstreamError("Supabase Auth returned an invalid response");
  }
  if (typeof user.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)) {
    throw new SupabaseAuthUpstreamError("Supabase Auth returned an invalid user");
  }

  const metadata = user.user_metadata ?? {};
  const displayName = [metadata.display_name, metadata.full_name, metadata.name]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);
  const photoURL = [metadata.avatar_url, metadata.picture]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);

  return {
    uid: user.id,
    ...(typeof user.email === "string" ? { email: user.email } : {}),
    emailVerified: Boolean(user.email_confirmed_at),
    ...(displayName ? { displayName } : {}),
    ...(photoURL ? { photoURL } : {}),
    ...(readAuthTime(token) ? { authTime: readAuthTime(token) } : {}),
  };
}

/** Extracts a Bearer token from the Authorization header. */
export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\\s+(.+)$/i.exec(authHeader);
  return match ? match[1] : null;
}
