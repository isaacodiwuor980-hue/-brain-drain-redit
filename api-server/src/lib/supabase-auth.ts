/**
 * Verify Supabase access tokens against the Supabase Auth user endpoint.
 * The Auth API validates the presented access token and returns the canonical
 * user. Access-token revocation semantics remain bounded by Supabase JWT
 * lifetime; sensitive operations need explicit session checks if immediate
 * revocation is a requirement. We only accept the UUID returned by Auth itself.
 */
import { config } from "./config";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 5_000;

interface SupabaseUser {
  id?: unknown;
  email?: unknown;
  email_confirmed_at?: unknown;
  user_metadata?: unknown;
  app_metadata?: unknown;
}

export interface VerifiedAuth {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  photoURL?: string;
  authTime?: number;
}

export class SupabaseAuthUpstreamError extends Error {}
export class SupabaseAuthConfigurationError extends Error {}
export class SupabaseAuthInvalidTokenError extends Error {}

export function extractBearerToken(header: string | undefined): string {
  if (!header) return "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(header.trim());
  return match?.[1] || "";
}

function decodeClaims(token: string): Record<string, unknown> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return {};
    const payload = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(payload);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * Local JWT-shape validation. Anything that cannot be a JWT is invalid
 * credentials — regardless of whether Supabase Auth is configured. Without
 * this check, dot-count garbage like "not.a.jwt" slipped past the token gate
 * and surfaced the server's configuration error (HTTP 500) for user input.
 */
function looksLikeJwt(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) return false;
  try {
    const header: unknown = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return Boolean(header) && typeof header === "object" && !Array.isArray(header) &&
      Boolean(payload) && typeof payload === "object" && !Array.isArray(payload);
  } catch {
    return false;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function verifySupabaseToken(token: string): Promise<VerifiedAuth> {
  if (!token || token.length > 16_384 || !looksLikeJwt(token)) {
    throw new SupabaseAuthInvalidTokenError("Invalid access token");
  }
  const { url, publishableKey } = config.supabase;
  if (!url || !publishableKey) throw new SupabaseAuthConfigurationError("Supabase Auth is not configured");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: globalThis.Response | null = null;
  let bodyConsumed = false;
  let user: SupabaseUser;
  try {
    response = await fetch(`${url.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403) {
      throw new SupabaseAuthInvalidTokenError("Invalid or expired access token");
    }
    if (!response.ok) throw new SupabaseAuthUpstreamError("Supabase Auth unavailable");

    // Keep the timeout active until the response body is fully consumed.
    user = await response.json() as SupabaseUser;
    bodyConsumed = true;
  } catch (error) {
    if (error instanceof SupabaseAuthInvalidTokenError || error instanceof SupabaseAuthUpstreamError) {
      throw error;
    }
    throw new SupabaseAuthUpstreamError("Supabase Auth unavailable");
  } finally {
    clearTimeout(timeout);
    if (!bodyConsumed) {
      await response?.body?.cancel?.().catch(() => undefined);
    }
  }

  if (typeof user.id !== "string" || !UUID_PATTERN.test(user.id)) {
    throw new SupabaseAuthInvalidTokenError("Supabase Auth returned an invalid user identity");
  }
  const claims = decodeClaims(token);
  const expectedIssuer = `${url.replace(/\/+$/, "")}/auth/v1`;
  const audience = claims.aud;
  const hasAuthenticatedAudience = audience === "authenticated" ||
    (Array.isArray(audience) && audience.includes("authenticated"));
  // Auth validates the signature, expiry and presented user token. These
  // explicit claim checks exclude anon/service-role tokens and other projects.
  if (claims.iss !== expectedIssuer || claims.role !== "authenticated" || !hasAuthenticatedAudience) {
    throw new SupabaseAuthInvalidTokenError("Access token is not a user session for this project");
  }
  if (claims.sub !== user.id) throw new SupabaseAuthInvalidTokenError("Access token subject mismatch");

  const metadata = user.user_metadata && typeof user.user_metadata === "object"
    ? user.user_metadata as Record<string, unknown>
    : {};
  const displayName = text(metadata.display_name) || text(metadata.full_name) || text(metadata.name);
  const photoURL = text(metadata.avatar_url) || text(metadata.picture);
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  const amrTimes = amr
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object" && !Array.isArray(entry)))
    .map(entry => entry.timestamp)
    .filter((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  const authTime = amrTimes.length ? Math.max(...amrTimes) : undefined;
  return {
    uid: user.id,
    email: text(user.email),
    emailVerified: Boolean(user.email_confirmed_at),
    ...(displayName ? { displayName } : {}),
    ...(photoURL ? { photoURL } : {}),
    ...(typeof authTime === "number" && Number.isSafeInteger(authTime) && authTime > 0 ? { authTime } : {}),
  };
}
