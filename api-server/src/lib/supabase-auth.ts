import { config } from "./config";

export interface VerifiedAuth {
  uid: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  photoURL?: string;
  authTime?: number;
}

export class SupabaseAuthError extends Error {
  constructor(message: string, readonly status: number, readonly retryable = false) {
    super(message);
    this.name = "SupabaseAuthError";
  }
}

function verifiedAuthTime(token: string): number | undefined {
  try {
    const segment = token.split(".")[1];
    if (!segment) return undefined;
    const payload = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as { auth_time?: unknown };
    return typeof payload.auth_time === "number" && Number.isSafeInteger(payload.auth_time) && payload.auth_time > 0
      ? payload.auth_time
      : undefined;
  } catch {
    return undefined;
  }
}

export async function verifySupabaseAccessToken(token: string | null): Promise<VerifiedAuth> {
  if (!token) throw new SupabaseAuthError("Authentication required", 401);
  if (!config.supabase.isAuthConfigured) throw new SupabaseAuthError("Authentication service is not configured", 503, true);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(config.supabase.timeoutMs, 5000));
  try {
    const response = await fetch(`${config.supabase.url.replace(/\/+$/, "")}/auth/v1/user`, {
      headers: { apikey: config.supabase.publishableKey, Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) {
      throw new SupabaseAuthError("Authentication required", 401);
    }
    if (!response.ok) throw new SupabaseAuthError("Authentication service temporarily unavailable", 503, true);

    const user = await response.json() as {
      id?: unknown;
      email?: unknown;
      email_confirmed_at?: unknown;
      user_metadata?: Record<string, unknown>;
    };
    if (typeof user.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)) {
      throw new SupabaseAuthError("Authentication service returned an invalid user", 503, true);
    }
    const metadata = user.user_metadata ?? {};
    const displayName = metadata.display_name ?? metadata.full_name ?? metadata.name;
    const photoURL = metadata.avatar_url ?? metadata.picture;
    const authTime = verifiedAuthTime(token);
    return {
      uid: user.id,
      ...(typeof user.email === "string" ? { email: user.email } : {}),
      emailVerified: typeof user.email_confirmed_at === "string" && user.email_confirmed_at.length > 0,
      ...(typeof displayName === "string" ? { displayName } : {}),
      ...(typeof photoURL === "string" ? { photoURL } : {}),
      ...(authTime !== undefined ? { authTime } : {}),
    };
  } catch (error) {
    if (error instanceof SupabaseAuthError) throw error;
    throw new SupabaseAuthError(
      controller.signal.aborted ? "Authentication service timed out" : "Authentication service temporarily unavailable",
      503,
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
}