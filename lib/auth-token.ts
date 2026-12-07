import { supabaseAuth } from "./supabase-auth";

/** Capture identity and access token from the same Supabase session. */
export async function getAuthSession(): Promise<{ uid: string; token: string | null } | null> {
  try {
    const session = await supabaseAuth.getSession();
    if (!session) return null;
    const token = await supabaseAuth.getAccessToken(session.user.id);
    const latest = supabaseAuth.getCurrentSession();
    if (!token || !latest || latest.user.id !== session.user.id) return null;
    return { uid: latest.user.id, token };
  } catch {
    return null;
  }
}

export async function getAuthToken(forceRefresh = false): Promise<string | null> {
  try {
    const before = supabaseAuth.getCurrentSession();
    if (!before) return null;
    const token = await supabaseAuth.getAccessToken(before.user.id, forceRefresh);
    const after = supabaseAuth.getCurrentSession();
    return after?.user.id === before.user.id ? token : null;
  } catch {
    return null;
  }
}

export async function onAuthChanged(cb: (signedIn: boolean) => void): Promise<() => void> {
  const unsubscribe = supabaseAuth.subscribe((_event, session) => cb(Boolean(session)));
  void supabaseAuth.initialize().catch(() => cb(false));
  return unsubscribe;
}
