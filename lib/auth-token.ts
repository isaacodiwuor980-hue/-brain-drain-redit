/** Supabase Auth token helpers. The UUID and token are read from one session. */
import { getAuthSession as readSession, getAuthToken as readToken, onAuthChanged as subscribeAuth } from "./supabase-auth";

export async function getAuthSession(): Promise<{ uid: string; token: string | null } | null> {
  try { return await readSession(); } catch { return null; }
}

export async function getAuthToken(_forceRefresh = false): Promise<string | null> {
  try { return await readToken(); } catch { return null; }
}

export async function onAuthChanged(cb: (signedIn: boolean) => void): Promise<() => void> {
  return subscribeAuth(session => cb(Boolean(session)));
}