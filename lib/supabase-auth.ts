import { env } from "./env";

const STORAGE_KEY = "brain-drain-supabase-session-v1";
const AUTH_TIMEOUT_MS = 12_000;

export interface SupabaseAuthUser {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
}

export interface SupabaseAuthSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: SupabaseAuthUser;
}

export class SupabaseAuthError extends Error {
  constructor(message: string, readonly status = 0, readonly code?: string) {
    super(message);
    this.name = "SupabaseAuthError";
  }
}

type AuthPayload = Partial<SupabaseAuthSession> & {
  user?: SupabaseAuthUser;
  msg?: string;
  message?: string;
  error_description?: string;
  error?: string;
  code?: string;
};
type AuthListener = (session: SupabaseAuthSession | null) => void;
const listeners = new Set<AuthListener>();
let refreshInFlight: Promise<SupabaseAuthSession | null> | null = null;

function configuration(): { url: string; key: string } {
  if (!env.supabaseUrl || !env.supabasePublishableKey) {
    throw new SupabaseAuthError("Supabase Auth is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.", 503, "auth_not_configured");
  }
  return { url: env.supabaseUrl, key: env.supabasePublishableKey };
}

function readStoredSession(): SupabaseAuthSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as Partial<SupabaseAuthSession>;
    if (typeof session.access_token !== "string" || typeof session.refresh_token !== "string" ||
        typeof session.expires_at !== "number" || typeof session.user?.id !== "string") {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return session as SupabaseAuthSession;
  } catch { return null; }
}

function notify(session: SupabaseAuthSession | null): void {
  for (const listener of listeners) {
    try { listener(session); } catch { /* One listener cannot interrupt the others. */ }
  }
}

function persistSession(session: SupabaseAuthSession | null): void {
  try {
    if (session) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    throw new SupabaseAuthError("Browser session storage is unavailable.", 0, "storage_unavailable");
  }
  notify(session);
}

async function authRequest<T>(path: string, options: { method?: string; body?: unknown; accessToken?: string } = {}): Promise<T> {
  const { url, key } = configuration();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/auth/v1/${path}`, {
      method: options.method ?? "GET",
      headers: {
        apikey: key,
        ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({})) as AuthPayload;
    if (!response.ok) {
      const message = payload.msg || payload.message || payload.error_description || payload.error || "Authentication request failed.";
      throw new SupabaseAuthError(message, response.status, payload.code || payload.error);
    }
    return payload as T;
  } catch (error) {
    if (error instanceof SupabaseAuthError) throw error;
    throw new SupabaseAuthError(controller.signal.aborted ? "Authentication request timed out." : "Authentication service is unreachable.", 0, "auth_network_error");
  } finally { window.clearTimeout(timeout); }
}

function normalizeSession(payload: AuthPayload): SupabaseAuthSession | null {
  if (!payload.access_token || !payload.refresh_token || !payload.user?.id) return null;
  const expiresIn = Number(payload.expires_in ?? 3600);
  const expiresAt = Number(payload.expires_at ?? Math.floor(Date.now() / 1000) + expiresIn);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(expiresAt)) {
    throw new SupabaseAuthError("Authentication service returned an invalid session.", 502, "invalid_session");
  }
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    token_type: payload.token_type ?? "bearer",
    expires_in: expiresIn,
    expires_at: expiresAt,
    user: payload.user,
  };
}

async function refreshSession(session: SupabaseAuthSession): Promise<SupabaseAuthSession | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const payload = await authRequest<AuthPayload>("token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: session.refresh_token },
      });
      const next = normalizeSession(payload);
      if (!next) throw new SupabaseAuthError("Session refresh returned no session.", 502, "invalid_refresh");
      const current = readStoredSession();
      if (current && current.refresh_token !== session.refresh_token) return current;
      persistSession(next);
      return next;
    } catch (error) {
      if (error instanceof SupabaseAuthError && [400, 401, 403].includes(error.status)) {
        const current = readStoredSession();
        if (!current || current.refresh_token === session.refresh_token) persistSession(null);
        return null;
      }
      throw error;
    } finally { refreshInFlight = null; }
  })();
  return refreshInFlight;
}

const PKCE_VERIFIER_KEY = "brain-drain-supabase-pkce-verifier-v1";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const verifier = base64UrlEncode(random);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64UrlEncode(new Uint8Array(digest)) };
}

function cleanAuthCallbackUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("code");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  url.searchParams.delete("error_code");
  url.searchParams.delete("provider_token");
  url.searchParams.delete("provider_refresh_token");
  window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
}

async function consumeOAuthCallback(): Promise<SupabaseAuthSession | null> {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const authError = params.get("error_description") || params.get("error");
  if (authError) {
    cleanAuthCallbackUrl();
    try { window.sessionStorage.removeItem(PKCE_VERIFIER_KEY); } catch { /* Best-effort cleanup. */ }
    throw new SupabaseAuthError(authError, 401, "oauth_denied");
  }
  if (!code) return null;

  let verifier: string | null = null;
  try { verifier = window.sessionStorage.getItem(PKCE_VERIFIER_KEY); } catch { /* Storage unavailable. */ }
  cleanAuthCallbackUrl();
  try { window.sessionStorage.removeItem(PKCE_VERIFIER_KEY); } catch { /* Best-effort cleanup. */ }
  if (!verifier) throw new SupabaseAuthError("This sign-in attempt cannot be verified in this browser. Start again.", 400, "pkce_verifier_missing");

  const payload = await authRequest<AuthPayload>("token?grant_type=pkce", {
    method: "POST",
    body: { auth_code: code, code_verifier: verifier },
  });
  const session = normalizeSession(payload);
  if (!session) throw new SupabaseAuthError("The sign-in code did not return a valid session.", 502, "pkce_exchange_invalid");
  persistSession(session);
  return session;
}
export async function getSession(): Promise<SupabaseAuthSession | null> {
  let session = (await consumeOAuthCallback()) ?? readStoredSession();
  if (!session) return null;
  if (session.expires_at <= Math.floor(Date.now() / 1000) + 60) {
    session = await refreshSession(session);
    if (!session) return null;
  }
  try {
    const user = await authRequest<SupabaseAuthUser>("user", { accessToken: session.access_token });
    const validated = { ...session, user };
    persistSession(validated);
    return validated;
  } catch (error) {
    if (error instanceof SupabaseAuthError && [401, 403].includes(error.status)) {
      persistSession(null);
      return null;
    }
    throw error;
  }
}

export async function getAuthSession(): Promise<{ uid: string; token: string | null } | null> {
  let session = readStoredSession();
  if (!session) return null;
  if (session.expires_at <= Math.floor(Date.now() / 1000) + 45) {
    session = await refreshSession(session);
    if (!session) return null;
  }
  const current = readStoredSession();
  if (!current || current.access_token !== session.access_token) return null;
  return { uid: session.user.id, token: session.access_token };
}

export async function getAuthToken(): Promise<string | null> {
  return (await getAuthSession())?.token ?? null;
}

export function onAuthChanged(listener: AuthListener): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener(readStoredSession());
  };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

export async function signInWithPassword(email: string, password: string): Promise<SupabaseAuthSession> {
  const payload = await authRequest<AuthPayload>("token?grant_type=password", {
    method: "POST", body: { email: email.trim(), password },
  });
  const session = normalizeSession(payload);
  if (!session) throw new SupabaseAuthError("Sign-in did not return an active session.", 401, "missing_session");
  persistSession(session);
  return session;
}

export async function signUpWithPassword(email: string, password: string, displayName: string): Promise<{ user: SupabaseAuthUser | null; session: SupabaseAuthSession | null }> {
  const payload = await authRequest<AuthPayload>("signup", {
    method: "POST", body: { email: email.trim(), password, data: { display_name: displayName.trim() } },
  });
  const session = normalizeSession(payload);
  if (session) persistSession(session);
  return { user: payload.user ?? null, session };
}

export async function signInWithOAuth(provider: "google"): Promise<void> {
  const { url } = configuration();
  const { verifier, challenge } = await createPkcePair();
  try { window.sessionStorage.setItem(PKCE_VERIFIER_KEY, verifier); }
  catch { throw new SupabaseAuthError("Secure sign-in storage is unavailable in this browser.", 0, "pkce_storage_unavailable"); }
  const query = new URLSearchParams({
    provider,
    redirect_to: window.location.origin,
    code_challenge: challenge,
    code_challenge_method: "s256",
  });
  window.location.assign(`${url}/auth/v1/authorize?${query.toString()}`);
}

export async function updateAuthUser(data: Record<string, unknown>): Promise<SupabaseAuthUser> {
  const session = readStoredSession();
  if (!session) throw new SupabaseAuthError("Sign in to update your account.", 401);
  const user = await authRequest<SupabaseAuthUser>("user", { method: "PUT", accessToken: session.access_token, body: { data } });
  persistSession({ ...session, user });
  return user;
}

export async function signOut(): Promise<void> {
  const session = readStoredSession();
  if (!session) return;
  await authRequest<void>("logout?scope=global", { method: "POST", accessToken: session.access_token });
  persistSession(null);
}