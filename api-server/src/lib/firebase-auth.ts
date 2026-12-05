/**
 * Firebase ID token verification using Node's built-in WebCrypto.
 * No external JWT dependency — Firebase tokens are RS256 and we only need
 * to verify the signature and standard claims.
 *
 * Public keys are fetched from Google's JWKS endpoint and cached according
 * to the Cache-Control max-age header.
 */

import { config } from "./config";

interface DecodedToken {
  header: {
    alg: string;
    kid: string;
    typ: string;
  };
  payload: {
    iss: string;
    aud: string;
    sub: string;
    iat: number;
    exp: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
    firebase?: {
      sign_in_provider?: string;
    };
    [key: string]: unknown;
  };
  signature: Uint8Array;
  signingInput: string;
}

export interface VerifiedAuth {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  photoURL?: string;
  /** Verified Firebase auth_time in Unix seconds, when present and valid. */
  authTime?: number;
  /** Server-returned Firebase account creation timestamp in milliseconds. */
  accountCreatedAt?: number;
}

// Distinguish provider failures/configuration from malformed or revoked tokens.
export class FirebaseAuthUpstreamError extends Error {}
export class FirebaseAuthConfigurationError extends Error {}

interface CachedAccountStatus {
  disabled: boolean;
  validSince: number;
  createdAt: number | null;
  expiresAt: number;
}

const accountStatusCache = new Map<string, CachedAccountStatus>();
const accountStatusRequests = new Map<string, Promise<Omit<CachedAccountStatus, "expiresAt">>>();
const ACCOUNT_STATUS_CACHE_MS = 5_000;
const ACCOUNT_STATUS_TIMEOUT_MS = 5_000;
const MAX_ACCOUNT_STATUS_CACHE_ENTRIES = 5_000;

interface CachedKey {
  key: CryptoKey;
  expiresAt: number;
}

const keyCache = new Map<string, CachedKey>();
// Cache the whole JWKS set as well as individual keys. Without this, every
// attacker-controlled unknown kid can force another outbound Google request.
let keySetExpiresAt = 0;
let keyRefreshRetryAt = 0;
let keyRefreshPromise: Promise<void> | null = null;
const JWKS_REFRESH_TIMEOUT_MS = 5_000;
const JWKS_FAILURE_BACKOFF_MS = 5_000;
const FIREBASE_JWKS_URL =
  "https://www.googleapis.com/robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com";
const ALLOWED_CLOCK_SKEW_MS = 5 * 1000;

function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (padded.length % 4)) % 4);
  return Uint8Array.from(
    atob(padded + padding),
    (c) => c.charCodeAt(0),
  );
}

function decodeToken(token: string): DecodedToken {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed token: expected 3 segments");
  }

  const headerBytes = base64UrlDecode(parts[0]);
  const payloadBytes = base64UrlDecode(parts[1]);
  const signature = base64UrlDecode(parts[2]);

  const header = JSON.parse(new TextDecoder().decode(headerBytes));
  const payload = JSON.parse(new TextDecoder().decode(payloadBytes));

  return {
    header,
    payload,
    signature,
    signingInput: `${parts[0]}.${parts[1]}`,
  };
}

function parseCacheControlMaxAge(header: string | null): number {
  if (!header) return 3600;
  const match = /max-age=(\d+)/i.exec(header);
  return match ? Number(match[1]) : 3600;
}

async function fetchFirebaseAccountStatus(
  token: string,
  uid: string,
): Promise<Omit<CachedAccountStatus, "expiresAt">> {
  const apiKey = config.firebase.webApiKey;
  if (typeof apiKey !== "string" || apiKey.length < 20) {
    throw new FirebaseAuthConfigurationError("Firebase Web API key is not configured");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ACCOUNT_STATUS_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        body: JSON.stringify({ idToken: token }),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      const body = await response.json().catch(() => null) as {
        error?: { message?: unknown };
      } | null;
      const message = typeof body?.error?.message === "string" ? body.error.message : "";
      if (/^(USER_NOT_FOUND|USER_DISABLED|INVALID_ID_TOKEN|TOKEN_EXPIRED)$/.test(message)) {
        throw new Error("Firebase account is no longer active");
      }
      throw new FirebaseAuthUpstreamError("Firebase account status unavailable");
    }

    const body = await response.json() as {
      users?: Array<{ localId?: unknown; disabled?: unknown; validSince?: unknown; createdAt?: unknown }>;
    };
    const user = Array.isArray(body?.users) && body.users.length === 1
      ? body.users[0]
      : undefined;
    const validSinceRaw = user?.validSince;
    const validSince = typeof validSinceRaw === "string" && /^\d+$/.test(validSinceRaw)
      ? Number(validSinceRaw)
      : typeof validSinceRaw === "number" && Number.isSafeInteger(validSinceRaw)
        ? validSinceRaw
        : NaN;

    if (
      !user ||
      user.localId !== uid ||
      typeof user.disabled !== "boolean" ||
      !Number.isSafeInteger(validSince) ||
      validSince < 0
    ) {
      throw new FirebaseAuthUpstreamError("Firebase account status response is invalid");
    }

    const createdAtRaw = user.createdAt;
    const createdAt = typeof createdAtRaw === "string" && /^\\d+$/.test(createdAtRaw)
      ? Number(createdAtRaw)
      : typeof createdAtRaw === "number" && Number.isSafeInteger(createdAtRaw)
        ? createdAtRaw
        : null;

    return {
      disabled: user.disabled,
      validSince,
      // Missing or malformed creation metadata must not break ordinary sign-in,
      // but it cannot qualify an unmapped account for automatic provisioning.
      createdAt: createdAt !== null && Number.isSafeInteger(createdAt) &&
        createdAt > 0 && createdAt <= Date.now() + 5_000
        ? createdAt
        : null,
    };
  } catch (error) {
    if (
      error instanceof FirebaseAuthUpstreamError ||
      error instanceof FirebaseAuthConfigurationError
    ) throw error;
    if (error instanceof Error && error.message === "Firebase account is no longer active") {
      throw error;
    }
    throw new FirebaseAuthUpstreamError("Firebase account status unavailable");
  } finally {
    clearTimeout(timeout);
  }
}

async function verifyFirebaseAccountStatus(
  token: string,
  uid: string,
  issuedAt: number,
): Promise<number | null> {
  const now = Date.now();
  let status = accountStatusCache.get(uid);

  if (status && status.expiresAt <= now) {
    accountStatusCache.delete(uid);
    status = undefined;
  }

  if (!status) {
    let request = accountStatusRequests.get(uid);
    if (!request) {
      request = fetchFirebaseAccountStatus(token, uid);
      accountStatusRequests.set(uid, request);
    }
    try {
      const fetched = await request;
      status = { ...fetched, expiresAt: Date.now() + ACCOUNT_STATUS_CACHE_MS };
      accountStatusCache.set(uid, status);
      // Bound the process cache against account churn. Map iteration order is
      // insertion order, so evicting the oldest entry is deterministic.
      while (accountStatusCache.size > MAX_ACCOUNT_STATUS_CACHE_ENTRIES) {
        const oldest = accountStatusCache.keys().next().value;
        if (typeof oldest !== "string") break;
        accountStatusCache.delete(oldest);
      }
    } finally {
      if (accountStatusRequests.get(uid) === request) accountStatusRequests.delete(uid);
    }
  }

  if (status.disabled || issuedAt < status.validSince) {
    throw new Error("Firebase ID token is revoked or the account is disabled");
  }
  return status.createdAt;
}

async function refreshPublicKeys(): Promise<void> {
  if (keyRefreshPromise) {
    await keyRefreshPromise;
    return;
  }

  if (keyRefreshRetryAt > Date.now()) {
    throw new FirebaseAuthUpstreamError("Firebase public keys unavailable");
  }

  const refresh = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), JWKS_REFRESH_TIMEOUT_MS);

    try {
      const response = await fetch(FIREBASE_JWKS_URL, { signal: controller.signal });
      if (!response.ok) throw new Error("JWKS response unavailable");

      const maxAge = parseCacheControlMaxAge(response.headers.get("cache-control"));
      const ttlMs = Math.max(1_000, Math.min(maxAge, 86_400) * 1_000);
      const body = await response.json() as {
        keys?: Array<JsonWebKey & { kid?: string }>;
      };
      if (!body || !Array.isArray(body.keys)) throw new Error("Invalid JWKS response");

      const refreshed = new Map<string, CachedKey>();
      const expiresAt = Date.now() + ttlMs;
      for (const jwk of body.keys) {
        if (!jwk || typeof jwk.kid !== "string" || jwk.kid.length === 0 || jwk.kid.length > 256) {
          continue;
        }
        const publicKey = await crypto.subtle.importKey(
          "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
        );
        refreshed.set(jwk.kid, { key: publicKey, expiresAt });
      }

      // Replace atomically only after the complete response has been parsed
      // and its keys imported. Removed keys must not survive a rotation.
      keyCache.clear();
      for (const [kid, cached] of refreshed) keyCache.set(kid, cached);
      keySetExpiresAt = expiresAt;
      keyRefreshRetryAt = 0;
    } catch {
      // Unknown-kid traffic must not create an outbound fetch storm during an
      // upstream outage. Known, still-valid cached keys remain usable.
      keyRefreshRetryAt = Date.now() + JWKS_FAILURE_BACKOFF_MS;
      throw new FirebaseAuthUpstreamError("Firebase public keys unavailable");
    } finally {
      clearTimeout(timeout);
    }
  })();

  keyRefreshPromise = refresh;
  try {
    await refresh;
  } finally {
    if (keyRefreshPromise === refresh) keyRefreshPromise = null;
  }
}

async function fetchPublicKey(kid: string): Promise<CryptoKey> {
  if (typeof kid !== "string" || kid.length === 0 || kid.length > 256) {
    throw new Error("Firebase public key not found");
  }

  const now = Date.now();
  const cached = keyCache.get(kid);
  if (cached && cached.expiresAt > now) return cached.key;

  // A fresh JWKS response is authoritative, including for unknown kids. Do
  // not refetch until its Cache-Control lifetime expires.
  if (keySetExpiresAt > now) throw new Error("Firebase public key not found");

  await refreshPublicKeys();

  const next = keyCache.get(kid);
  if (!next || next.expiresAt <= Date.now()) {
    throw new Error("Firebase public key not found");
  }
  return next.key;
}

function verifyClaims(decoded: DecodedToken): VerifiedAuth {
  const { payload } = decoded;
  const now = Math.floor(Date.now() / 1000);
  const projectId = config.firebase.projectId;

  if (!projectId) {
    throw new Error("Firebase project ID is not configured");
  }

  if (decoded.header.alg !== "RS256") {
    throw new Error(`Unsupported token algorithm: ${decoded.header.alg}`);
  }

  if (payload.aud !== projectId) {
    throw new Error("Token audience does not match the Firebase project");
  }

  const issuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== issuer) {
    throw new Error("Token issuer does not match the Firebase project");
  }

  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error("Token has invalid subject");
  }

  // Arithmetic comparisons against undefined, strings or NaN can silently
  // pass. Require numeric integer timestamps before enforcing their bounds.
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= 0 ||
      !Number.isSafeInteger(payload.iat) || payload.iat <= 0) {
    throw new Error("Token has invalid timestamps");
  }
  if (payload.exp + ALLOWED_CLOCK_SKEW_MS / 1000 < now) {
    throw new Error("Token has expired");
  }

  if (payload.iat - ALLOWED_CLOCK_SKEW_MS / 1000 > now) {
    throw new Error("Token issued in the future");
  }

  return {
    uid: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true,
    displayName: payload.name,
    photoURL: payload.picture,
    // Missing/malformed freshness does not change legacy authentication, but
    // cannot authorize a sensitive action that requires recent sign-in.
    ...(typeof payload.auth_time === "number" && Number.isSafeInteger(payload.auth_time) &&
        payload.auth_time > 0 && payload.auth_time <= now && payload.auth_time <= payload.iat
      ? { authTime: payload.auth_time } : {}),
  };
}

export async function verifyFirebaseToken(
  token: string | undefined | null,
): Promise<VerifiedAuth> {
  if (!token) {
    throw new Error("Missing authentication token");
  }

  const decoded = decodeToken(token);
  const publicKey = await fetchPublicKey(decoded.header.kid);

  const signingInputBytes = new TextEncoder().encode(decoded.signingInput);
  // Copy the signature into a fresh ArrayBuffer-backed Uint8Array to satisfy
  // the strict BufferSource typing.
  const signatureBytes = new Uint8Array(decoded.signature.byteLength);
  signatureBytes.set(decoded.signature);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    signatureBytes,
    signingInputBytes,
  );

  if (!valid) {
    throw new Error("Invalid token signature");
  }

  const verified = verifyClaims(decoded);
  if (config.firebase.checkRevoked === true) {
    const accountCreatedAt = await verifyFirebaseAccountStatus(token, verified.uid, decoded.payload.iat);
    return accountCreatedAt === null ? verified : { ...verified, accountCreatedAt };
  }
  return verified;
}

/** Extracts a Bearer token from the Authorization header. */
export function extractBearerToken(
  authHeader: string | undefined,
): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  return match ? match[1] : null;
}
