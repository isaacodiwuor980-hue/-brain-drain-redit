/**
 * Firebase ID token verification using Node WebCrypto.
 * Keys are cached according to Google JWKS cache headers and refreshed once
 * for concurrent requests. Invalid tokens are never classified as outages.
 */
import { config } from "./config";

interface DecodedToken {
  header: { alg: "RS256"; kid: string; typ?: string };
  payload: Record<string, unknown>;
  signature: Uint8Array;
  signingInput: string;
}

export interface VerifiedAuth {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  photoURL?: string;
  /** Signature-verified Firebase auth_time in Unix seconds. */
  authTime?: number;
}

export class FirebaseAuthUpstreamError extends Error {
  constructor() { super("Firebase public keys unavailable"); this.name = "FirebaseAuthUpstreamError"; }
}
export class FirebaseAuthConfigurationError extends Error {
  constructor() { super("Firebase project ID is not configured"); this.name = "FirebaseAuthConfigurationError"; }
}
export class FirebaseAuthTokenError extends Error {
  constructor(message = "Invalid Firebase token") { super(message); this.name = "FirebaseAuthTokenError"; }
}

interface CachedKey { key: CryptoKey; expiresAt: number }
const keyCache = new Map<string, CachedKey>();
const FIREBASE_JWKS_URL = "https://www.googleapis.com/robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com";
const ALLOWED_CLOCK_SKEW_SECONDS = 5;
const MAX_TOKEN_LENGTH = 16 * 1024;
const JWKS_TIMEOUT_MS = 4_000;
const MAX_KEY_CACHE_SECONDS = 6 * 60 * 60;
let keyRefreshInFlight: Promise<void> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64UrlDecode(input: string): Uint8Array {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) throw new FirebaseAuthTokenError();
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (padded.length % 4)) % 4);
  try { return Uint8Array.from(atob(padded + padding), c => c.charCodeAt(0)); }
  catch { throw new FirebaseAuthTokenError(); }
}

function decodeToken(token: string): DecodedToken {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new FirebaseAuthTokenError();
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(part => !part || part.length > MAX_TOKEN_LENGTH)) {
    throw new FirebaseAuthTokenError();
  }
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])));
  } catch { throw new FirebaseAuthTokenError(); }
  const signature = base64UrlDecode(parts[2]);
  if (!isRecord(header) || !isRecord(payload) || signature.length === 0) throw new FirebaseAuthTokenError();
  if (header.alg !== "RS256") throw new FirebaseAuthTokenError("Unsupported token algorithm");
  if (header.typ !== undefined && header.typ !== "JWT") throw new FirebaseAuthTokenError();
  if (typeof header.kid !== "string" || header.kid.length < 1 || header.kid.length > 256 || !/^[A-Za-z0-9_-]+$/.test(header.kid)) {
    throw new FirebaseAuthTokenError();
  }
  return {
    header: { alg: "RS256", kid: header.kid, ...(header.typ === "JWT" ? { typ: "JWT" } : {}) },
    payload,
    signature,
    signingInput: `${parts[0]}.${parts[1]}`,
  };
}

function parseCacheControlMaxAge(header: string | null): number {
  if (!header) return 3_600;
  const match = /(?:^|,)\s*max-age=(\d+)/i.exec(header);
  if (!match) return 3_600;
  const seconds = Number(match[1]);
  return Number.isSafeInteger(seconds) ? Math.min(MAX_KEY_CACHE_SECONDS, Math.max(0, seconds)) : 3_600;
}

async function refreshPublicKeys(): Promise<void> {
  if (!keyRefreshInFlight) {
    keyRefreshInFlight = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), JWKS_TIMEOUT_MS);
      try {
        const response = await fetch(FIREBASE_JWKS_URL, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) throw new FirebaseAuthUpstreamError();
        const body: unknown = await response.json();
        if (!isRecord(body) || !Array.isArray(body.keys)) throw new FirebaseAuthUpstreamError();
        const maxAge = parseCacheControlMaxAge(response.headers.get("cache-control"));
        const expiresAt = Date.now() + maxAge * 1000;
        for (const entry of body.keys) {
          if (!isRecord(entry) || typeof entry.kid !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(entry.kid) || entry.kty !== "RSA") continue;
          if (entry.alg !== undefined && entry.alg !== "RS256") continue;
          if (entry.use !== undefined && entry.use !== "sig") continue;
          try {
            const key = await crypto.subtle.importKey(
              "jwk", entry as JsonWebKey,
              { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
            );
            keyCache.set(entry.kid, { key, expiresAt });
          } catch {
            // Ignore malformed/non-verification keys in the provider key set.
          }
        }
      } catch {
        // Do not expose provider response bodies, URLs or network details.
        throw new FirebaseAuthUpstreamError();
      } finally { clearTimeout(timeout); }
    })();
  }
  const pending = keyRefreshInFlight;
  try { await pending; }
  finally { if (keyRefreshInFlight === pending) keyRefreshInFlight = null; }
}

async function fetchPublicKey(kid: string): Promise<CryptoKey> {
  const cached = keyCache.get(kid);
  if (cached && cached.expiresAt > Date.now()) return cached.key;
  await refreshPublicKeys();
  const refreshed = keyCache.get(kid);
  if (!refreshed || refreshed.expiresAt <= Date.now()) {
    keyCache.delete(kid);
    throw new FirebaseAuthTokenError("Firebase public key not found");
  }
  return refreshed.key;
}

function verifyClaims(payload: Record<string, unknown>): VerifiedAuth {
  const now = Math.floor(Date.now() / 1000);
  const projectId = config.firebase.projectId;
  if (!projectId) throw new FirebaseAuthConfigurationError();
  if (payload.aud !== projectId) throw new FirebaseAuthTokenError("Token audience does not match the Firebase project");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new FirebaseAuthTokenError("Token issuer does not match the Firebase project");
  if (typeof payload.sub !== "string" || payload.sub.length < 1 || payload.sub.length > 128 || !/^[A-Za-z0-9_-]+$/.test(payload.sub)) {
    throw new FirebaseAuthTokenError();
  }
  const issuedAt = payload.iat;
  const expiresAt = payload.exp;
  if (!Number.isSafeInteger(issuedAt) || (issuedAt as number) <= 0 ||
      !Number.isSafeInteger(expiresAt) || (expiresAt as number) <= 0) throw new FirebaseAuthTokenError();
  if ((expiresAt as number) + ALLOWED_CLOCK_SKEW_SECONDS < now) throw new FirebaseAuthTokenError("Token has expired");
  if ((issuedAt as number) - ALLOWED_CLOCK_SKEW_SECONDS > now) throw new FirebaseAuthTokenError("Token issued in the future");
  const authTime = payload.auth_time;
  return {
    uid: payload.sub,
    ...(typeof payload.email === "string" ? { email: payload.email } : {}),
    emailVerified: payload.email_verified === true,
    ...(typeof payload.name === "string" ? { displayName: payload.name } : {}),
    ...(typeof payload.picture === "string" ? { photoURL: payload.picture } : {}),
    ...(typeof authTime === "number" && Number.isSafeInteger(authTime) && authTime > 0 &&
        authTime <= now && authTime <= (issuedAt as number) ? { authTime } : {}),
  };
}

export async function verifyFirebaseToken(token: string | undefined | null): Promise<VerifiedAuth> {
  if (!token) throw new FirebaseAuthTokenError();
  const decoded = decodeToken(token);
  if (!config.firebase.projectId) throw new FirebaseAuthConfigurationError();
  const publicKey = await fetchPublicKey(decoded.header.kid);
  const signingInput = new TextEncoder().encode(decoded.signingInput);
  const signature = new Uint8Array(decoded.signature.byteLength);
  signature.set(decoded.signature);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signingInput);
  if (!valid) throw new FirebaseAuthTokenError("Invalid token signature");
  return verifyClaims(decoded.payload);
}

/** Extracts a Bearer token from the Authorization header. */
export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}