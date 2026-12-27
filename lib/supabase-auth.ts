/**
 * Supabase Auth REST client.
 *
 * This application deliberately uses the Auth HTTP API directly so the auth
 * boundary stays small and auditable. Sessions use Supabase access/refresh
 * tokens, PKCE for OAuth and email verification, and the publishable key only.
 */
import { env } from "./env";

export interface SupabaseAuthUser {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  identities?: Array<{ provider?: string }>;
}

export interface SupabaseAuthSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: SupabaseAuthUser;
}

export type AuthEvent = "INITIAL_SESSION" | "SIGNED_IN" | "SIGNED_OUT" | "TOKEN_REFRESHED" | "USER_UPDATED" | "PASSWORD_RECOVERY";
type AuthListener = (event: AuthEvent, session: SupabaseAuthSession | null) => void;

const STORAGE_KEY = "brain-drain.supabase.auth.v1";
const PKCE_KEY = "brain-drain.supabase.pkce.v1";
const REFRESH_SKEW_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 12_000;
let currentSession: SupabaseAuthSession | null = null;
let initialized = false;
let initialization: Promise<SupabaseAuthSession | null> | null = null;
let refreshInFlight: Promise<SupabaseAuthSession | null> | null = null;
// Invalidates asynchronous refresh/update work when sign-in, sign-out or a
// cross-tab account/session change replaces the active session.
let sessionGeneration = 0;
const listeners = new Set<AuthListener>();

function configured(): boolean {
  return Boolean(env.supabase.url && env.supabase.publishableKey);
}

function authUrl(path: string): string {
  if (!configured()) throw new Error("Supabase Auth is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.");
  return `${env.supabase.url.replace(/\/+$/, "")}/auth/v1/${path.replace(/^\/+/, "")}`;
}

function readStoredSession(): SupabaseAuthSession | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SupabaseAuthSession>;
    if (
      typeof value.access_token !== "string" ||
      typeof value.refresh_token !== "string" ||
      typeof value.expires_at !== "number" ||
      !value.user ||
      typeof value.user.id !== "string"
    ) return null;
    return value as SupabaseAuthSession;
  } catch {
    return null;
  }
}

function persist(session: SupabaseAuthSession | null): void {
  sessionGeneration += 1;
  currentSession = session;
  try {
    if (session) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage may be disabled in a private or sandboxed browser. The live
    // session still works in memory for this page lifetime.
  }
  emit(session ? "SIGNED_IN" : "SIGNED_OUT", session);
}

function emit(event: AuthEvent, session: SupabaseAuthSession | null): void {
  for (const listener of listeners) {
    try { listener(event, session); } catch (error) { console.error("Supabase auth listener failed", error); }
  }
}

function sessionFromResponse(value: unknown): SupabaseAuthSession | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const user = data.user as SupabaseAuthUser | undefined;
  if (
    typeof data.access_token !== "string" ||
    typeof data.refresh_token !== "string" ||
    !user ||
    typeof user.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)
  ) return null;
  const expiresIn = Number(data.expires_in);
  const expiresAt = Number(data.expires_at);
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: typeof data.token_type === "string" ? data.token_type : "bearer",
    expires_in: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
    expires_at: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : Math.floor(Date.now() / 1000) + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600),
    user,
  };
}

async function request<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = new Headers(init.headers);
  headers.set("apikey", env.supabase.publishableKey);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Authorization", `Bearer ${accessToken || env.supabase.publishableKey}`);
  try {
    const response = await fetch(authUrl(path), { ...init, headers, signal: controller.signal });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const message = typeof body?.msg === "string" ? body.msg :
        typeof body?.message === "string" ? body.message :
        typeof body?.error_description === "string" ? body.error_description :
        typeof body?.error === "string" ? body.error : `Supabase Auth request failed (${response.status}).`;
      const error = new Error(message) as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = typeof body?.code === "string" ? body.code : undefined;
      throw error;
    }
    return body as T;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Supabase Auth request timed out. Check your connection and retry.", { cause: error });
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

function callbackUrl(): string {
  const url = new URL(window.location.href);
  for (const key of ["code", "error", "error_description", "token_hash", "type", "flow"]) {
    url.searchParams.delete(key);
  }
  return url.toString();
}

function safeCallbackType(value: string | null): string | null {
  return value && ["signup", "recovery", "email_change", "email", "invite", "magiclink"].includes(value) ? value : null;
}

function storePkceVerifier(verifier: string): void {
  try {
    // Remove a stale verifier before writing the one for this exact flow.
    window.sessionStorage.removeItem(PKCE_KEY);
    window.sessionStorage.setItem(PKCE_KEY, verifier);
  } catch {
    try { window.sessionStorage.removeItem(PKCE_KEY); } catch { /* best-effort */ }
    throw new Error("Supabase sign-in requires browser session storage. Enable site storage and retry.");
  }
}

async function exchangePkceCode(code: string): Promise<SupabaseAuthSession> {
  let verifier = "";
  try { verifier = window.sessionStorage.getItem(PKCE_KEY) || ""; } catch { /* no storage */ }
  if (!verifier) throw new Error("This sign-in link was opened in a different browser session. Request a new link and open it in the same browser.");
  const value = await request<unknown>("token?grant_type=pkce", {
    method: "POST",
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
  });
  const session = sessionFromResponse(value);
  if (!session) throw new Error("Supabase Auth did not return a valid session.");
  try { window.sessionStorage.removeItem(PKCE_KEY); } catch { /* no storage */ }
  return session;
}

async function handleAuthCallback(): Promise<{ session: SupabaseAuthSession | null; event?: AuthEvent }> {
  const url = new URL(window.location.href);
  const errorDescription = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (errorDescription) {
    window.history.replaceState({}, document.title, callbackUrl());
    throw new Error(errorDescription);
  }
  const code = url.searchParams.get("code");
  if (code) {
    const session = await exchangePkceCode(code);
    const event = url.searchParams.get("type") === "recovery" || url.searchParams.get("flow") === "recovery" ? "PASSWORD_RECOVERY" : "SIGNED_IN";
    window.history.replaceState({}, document.title, callbackUrl());
    return { session, event };
  }
  const tokenHash = url.searchParams.get("token_hash");
  const type = safeCallbackType(url.searchParams.get("type"));
  if (tokenHash && type) {
    const result = await request<unknown>("verify", {
      method: "POST",
      body: JSON.stringify({ token_hash: tokenHash, type }),
    });
    const session = sessionFromResponse(result);
    window.history.replaceState({}, document.title, callbackUrl());
    return { session, event: type === "recovery" ? "PASSWORD_RECOVERY" : session ? "SIGNED_IN" : undefined };
  }
  return { session: null };
}

async function refreshSession(): Promise<SupabaseAuthSession | null> {
  if (refreshInFlight) return refreshInFlight;
  const operation = async (): Promise<SupabaseAuthSession | null> => {
    let starting = currentSession || readStoredSession();
    if (!starting?.refresh_token) return null;

    const latest = readStoredSession();
    if (latest && (
      latest.user.id !== starting.user.id ||
      latest.refresh_token !== starting.refresh_token ||
      latest.access_token !== starting.access_token
    )) {
      const accountChanged = latest.user.id !== starting.user.id;
      sessionGeneration += 1;
      currentSession = latest;
      emit(accountChanged ? "SIGNED_IN" : "TOKEN_REFRESHED", latest);
      starting = latest;
      if (latest.expires_at > Math.floor(Date.now() / 1000) + REFRESH_SKEW_SECONDS) {
        return latest;
      }
    }

    const attemptGeneration = sessionGeneration;
    try {
      const value = await request<unknown>("token?grant_type=refresh_token", {
        method: "POST",
        body: JSON.stringify({ refresh_token: starting.refresh_token }),
      });
      const refreshed = sessionFromResponse(value);
      if (!refreshed) throw new Error("Supabase Auth returned an invalid refresh response.");

      // Never let a refresh that started for an old session resurrect it after
      // sign-out or overwrite a sign-in that completed in another tab.
      const latest = readStoredSession();
      if (sessionGeneration !== attemptGeneration) {
        const current = latest || currentSession;
        if (!current) return null;
        if (current.expires_at <= Math.floor(Date.now() / 1000)) return null;
        return current;
      }
      if (latest && (
        latest.user.id !== starting.user.id ||
        latest.refresh_token !== starting.refresh_token ||
        latest.access_token !== starting.access_token
      )) {
        const accountChanged = latest.user.id !== starting.user.id;
        sessionGeneration += 1;
        currentSession = latest;
        emit(accountChanged ? "SIGNED_IN" : "TOKEN_REFRESHED", latest);
        // Return the newer session rather than recursively calling
        // refreshSession() while this operation still owns refreshInFlight.
        // A subsequent getSession() can refresh it if it remains near expiry.
        return latest;
      }

      sessionGeneration += 1;
      currentSession = refreshed;
      try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(refreshed)); } catch { /* memory-only session */ }
      emit("TOKEN_REFRESHED", refreshed);
      return refreshed;
    } catch (error) {
      const status = (error as { status?: number })?.status;
      // Another tab may have replaced the refresh token while this request
      // was in flight. Never clear that newer session because an old refresh
      // token was rejected.
      const latestAfterFailure = readStoredSession();
      if (sessionGeneration !== attemptGeneration) {
        const current = latestAfterFailure || currentSession;
        if (!current || current.expires_at <= Math.floor(Date.now() / 1000)) return null;
        return current;
      }
      if (
        latestAfterFailure &&
        latestAfterFailure.refresh_token !== starting.refresh_token &&
        latestAfterFailure.expires_at > Math.floor(Date.now() / 1000)
      ) {
        const accountChanged = currentSession?.user.id !== latestAfterFailure.user.id;
        sessionGeneration += 1;
        currentSession = latestAfterFailure;
        emit(accountChanged ? "SIGNED_IN" : "TOKEN_REFRESHED", latestAfterFailure);
        return latestAfterFailure;
      }

      // Do not destroy a still-valid session during transient outages, and do
      // not clear a session that was replaced after this request began.
      if (status === 400 || status === 401) {
        const latest = readStoredSession();
        if (!latest || latest.refresh_token === starting.refresh_token) persist(null);
      }
      throw error;
    }
  };

  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    const requestWithLock = navigator.locks.request.bind(navigator.locks) as unknown as (
      name: string,
      callback: () => Promise<SupabaseAuthSession | null>,
    ) => Promise<SupabaseAuthSession | null>;
    refreshInFlight = requestWithLock("brain-drain-supabase-auth-refresh", operation);
  } else {
    refreshInFlight = operation();
  }
  try { return await refreshInFlight; }
  finally { refreshInFlight = null; }
}

async function freshSession(): Promise<SupabaseAuthSession | null> {
  if (!initialized) await supabaseAuth.initialize();
  const session = currentSession || readStoredSession();
  if (!session) return null;
  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at <= now + REFRESH_SKEW_SECONDS) return refreshSession();
  return session;
}

export const supabaseAuth = {
  isConfigured: configured,

  subscribe(listener: AuthListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  async initialize(): Promise<SupabaseAuthSession | null> {
    if (initialization) return initialization;
    const startingGeneration = sessionGeneration;
    initialization = (async () => {
      if (!configured()) {
        initialized = true;
        emit("INITIAL_SESSION", null);
        return null;
      }
      let session = currentSession || readStoredSession();
      try {
        const callback = await handleAuthCallback();

        // A local guest choice, sign-out, or newer sign-in can replace the
        // identity while the callback request is in flight. Never persist the
        // callback's late response over a newer session generation.
        if (sessionGeneration !== startingGeneration) {
          session = currentSession || readStoredSession();
          if (!session) {
            initialized = true;
            emit("INITIAL_SESSION", null);
            return null;
          }
        } else if (callback.session) {
          session = callback.session;
          persist(session);
          if (callback.event === "PASSWORD_RECOVERY") emit("PASSWORD_RECOVERY", session);
        }
      } catch (error) {
        console.error("Supabase Auth callback failed", error);
        throw error;
      }

      if (session) {
        currentSession = session;
        const validationGeneration = sessionGeneration;
        const now = Math.floor(Date.now() / 1000);
        if (session.expires_at <= now + REFRESH_SKEW_SECONDS) {
          session = await refreshSession();
        } else {
          // Validate persisted sessions with Auth before trusting their user data.
          try {
            const user = await request<SupabaseAuthUser>("user", { method: "GET" }, session.access_token);

            // An explicit local session clear while /user was in flight wins.
            // Do not re-persist the credential returned by the stale request.
            if (sessionGeneration !== validationGeneration) {
              session = currentSession || readStoredSession();
              if (!session) {
                initialized = true;
                emit("INITIAL_SESSION", null);
                return null;
              }
            } else {
              if (user.id !== session.user.id) throw new Error("Supabase session identity changed.");
              session = { ...session, user };
              currentSession = session;
              try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session)); } catch { /* no storage */ }
            }
          } catch (error) {
            const status = (error as { status?: number })?.status;
            if (status === 401 || status === 403) session = await refreshSession();
            else throw error;
          }
        }
      }

      // A refresh may also have completed after this initialization started.
      if (sessionGeneration !== startingGeneration && !session) {
        session = currentSession || readStoredSession();
      }
      initialized = true;
      emit("INITIAL_SESSION", session);
      return session;
    })();
    try { return await initialization; }
    finally { initialization = null; }
  },

  async getSession(): Promise<SupabaseAuthSession | null> {
    return freshSession();
  },

  async getAccessToken(expectedUserId?: string, forceRefresh = false): Promise<string | null> {
    const session = forceRefresh ? await refreshSession() : await freshSession();
    if (!session || (expectedUserId && session.user.id !== expectedUserId)) return null;
    return session.access_token;
  },

  async signInWithPassword(email: string, password: string): Promise<SupabaseAuthSession> {
    const value = await request<unknown>("token?grant_type=password", {
      method: "POST",
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    });
    const session = sessionFromResponse(value);
    if (!session) throw new Error("Email confirmation is required. Check your inbox, then sign in.");
    persist(session);
    return session;
  },

  async signUpWithPassword(email: string, password: string, displayName: string): Promise<SupabaseAuthSession | null> {
    const { verifier, challenge } = await createPkcePair();
    storePkceVerifier(verifier);
    const query = new URLSearchParams({ redirect_to: callbackUrl() });
    try {
      const value = await request<unknown>(`signup?${query.toString()}`, {
        method: "POST",
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
          data: { display_name: displayName.trim() },
          code_challenge: challenge,
          code_challenge_method: "s256",
        }),
      });
      const session = sessionFromResponse(value);
      if (session) persist(session);
      return session;
    } catch (error) {
      try { window.sessionStorage.removeItem(PKCE_KEY); } catch { /* no storage */ }
      throw error;
    }
  },

  async resendSignupConfirmation(email: string): Promise<void> {
    const { verifier, challenge } = await createPkcePair();
    storePkceVerifier(verifier);
    const query = new URLSearchParams({ redirect_to: callbackUrl() });
    await request(`resend?${query.toString()}`, {
      method: "POST",
      body: JSON.stringify({
        type: "signup",
        email: email.trim().toLowerCase(),
        code_challenge: challenge,
        code_challenge_method: "s256",
      }),
    });
  },

  async signInWithGoogle(): Promise<void> {
    const { verifier, challenge } = await createPkcePair();
    storePkceVerifier(verifier);
    const query = new URLSearchParams({
      provider: "google",
      redirect_to: callbackUrl(),
      code_challenge: challenge,
      code_challenge_method: "s256",
      scopes: "openid email profile",
    });
    window.location.assign(`${authUrl("authorize")}?${query.toString()}`);
  },

  async resetPasswordForEmail(email: string): Promise<void> {
    // Generate and persist a PKCE verifier before asking Auth to email a reset link.
    const { verifier, challenge } = await createPkcePair();
    storePkceVerifier(verifier);
    const redirect = new URL(callbackUrl());
    redirect.searchParams.set("flow", "recovery");
    try {
      await request(`recover?${new URLSearchParams({ redirect_to: redirect.toString() }).toString()}`, {
        method: "POST",
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          code_challenge: challenge,
          code_challenge_method: "s256",
        }),
      });
    } catch (error) {
      try { window.sessionStorage.removeItem(PKCE_KEY); } catch { /* best-effort */ }
      throw error;
    }
  },

  async updateUser(attributes: { password?: string; data?: Record<string, unknown> }): Promise<SupabaseAuthUser> {
    const session = await freshSession();
    if (!session) throw new Error("Authentication required.");
    const user = await request<SupabaseAuthUser>("user", {
      method: "PUT",
      body: JSON.stringify(attributes),
    }, session.access_token);
    if (user.id !== session.user.id) {
      throw new Error("Supabase updated a different account than the active session.");
    }

    // Preserve a same-user refresh that may have happened during the request,
    // but never write an older account's session over a newer cross-tab sign-in.
    const latest = readStoredSession() || currentSession;
    if (!latest || latest.user.id !== session.user.id) {
      throw new Error("Your sign-in changed during this account update. Refresh before trying again.");
    }
    const updated = { ...latest, user };
    sessionGeneration += 1;
    currentSession = updated;
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(updated)); } catch { /* no storage */ }
    emit("USER_UPDATED", updated);
    return user;
  },

  /**
   * Clear this browser's cached Supabase session without calling the global
   * logout endpoint. Used only after the user explicitly chooses local guest
   * mode; other devices and server-side sessions are not revoked.
   */
  clearLocalSession(): void {
    persist(null);
  },

  async signOut(): Promise<void> {
    const session = currentSession || readStoredSession();
    if (session?.access_token) {
      try { await request("logout?scope=global", { method: "POST" }, session.access_token); }
      finally { persist(null); }
    } else {
      persist(null);
    }
  },

  getCurrentSession(): SupabaseAuthSession | null {
    return currentSession || readStoredSession();
  },
};

// Keep cross-tab account changes visible and prevent one tab from retaining a
// stale identity after another tab signs out or rotates the refresh token.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const previousUserId = currentSession?.user.id || null;
    const next = readStoredSession();
    sessionGeneration += 1;
    currentSession = next;

    if (!next) {
      emit("SIGNED_OUT", null);
    } else if (previousUserId !== next.user.id) {
      // A different account signed in from another tab. Consumers must
      // reload the profile and replace the previous authenticated identity.
      emit("SIGNED_IN", next);
    } else {
      emit("TOKEN_REFRESHED", next);
    }
  });
}
