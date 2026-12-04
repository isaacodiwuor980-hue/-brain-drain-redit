import { idb } from "@/lib/db";
import { api } from "@/lib/api-client";
import { getAuthToken } from "@/lib/auth-token";

// A minimal user shape shared by authenticated Supabase users and local guest users.
export interface AppUser {
  id: string;
  uid: string;
  displayName: string | null;
  username?: string;
  email: string | null;
  photoURL: string | null;
  avatarUrl?: string;
}

export const isGuestUser = (user: AppUser | null): boolean =>
  !!user && user.uid.startsWith("guest-");

/**
 * Legacy fallback user ID — used when no user is signed in (e.g. during
 * SSR, in non-React code, or when the AuthProvider hasn't loaded yet).
 *
 * All new code should use useAuth().user?.uid instead. This constant
 * exists so legacy code that hasn't been migrated yet continues to work.
 */
export const LEGACY_USER_ID = "me";
export const LEGACY_USER_DISPLAY_NAME = "Me";

/**
 * Returns the user ID for the given AppUser, or LEGACY_USER_ID if null.
 * Use this in hooks/components that need a stable string ID but can
 * tolerate the legacy "me" fallback for guest/not-yet-loaded state.
 */
export function userIdOr(user: AppUser | null, fallback: string = LEGACY_USER_ID): string {
  return user?.uid ?? fallback;
}

/**
 * Returns the display name for the given AppUser, or LEGACY_USER_DISPLAY_NAME
 * if null/empty. Use this when rendering author names on posts/comments/etc.
 */
export function displayNameOr(user: AppUser | null, fallback: string = LEGACY_USER_DISPLAY_NAME): string {
  if (!user) return fallback;
  return user.displayName?.trim() || user.email?.split("@")[0] || fallback;
}

export interface PersonalityTestData {
  answers: Record<string, number>;
  isCompleted: boolean;
  updatedAt: number;
}

const PT_SETTINGS_ID = "personality-test";

async function syncPersonalityProgress(token: string, local: PersonalityTestData | null): Promise<PersonalityTestData | null> {
  const headers = { Authorization: "Bearer " + token };
  const remote = await api.get<PersonalityTestData | null>("/api/personality-progress", { headers, cache: "no-store" });
  if (remote && (!local || remote.updatedAt > local.updatedAt)) {
    await idb.put("settings", { ...remote, id: PT_SETTINGS_ID });
    return remote;
  }
  if (local && (!remote || local.updatedAt > remote.updatedAt)) {
    await api.request<PersonalityTestData>("/api/personality-progress", {
      method: "PUT", headers, json: { answers: local.answers, isCompleted: local.isCompleted },
    });
  }
  return local ?? remote;
}

/** Loads personality progress from the local cache and reconciles it with the authenticated account. */
export async function loadPersonalityTest(user: AppUser): Promise<PersonalityTestData | null> {
  const local = await idb.get<PersonalityTestData & { id: string }>("settings", PT_SETTINGS_ID);
  if (isGuestUser(user)) return local || null;
  const cached = local ? { answers: local.answers, isCompleted: local.isCompleted, updatedAt: local.updatedAt } : null;
  const token = await getAuthToken();
  if (!token) {
    if (cached) return cached;
    throw new Error("Your Supabase session is unavailable. Sign in again to load personality progress.");
  }
  if (cached) {
    void syncPersonalityProgress(token, cached).catch(error => { console.warn("Personality progress sync deferred", error); });
    return cached;
  }
  const remote = await syncPersonalityProgress(token, null);
  if (remote) await idb.put("settings", { ...remote, id: PT_SETTINGS_ID });
  return remote;
}

/** Saves locally first; cloud failures remain visible so the UI can report pending synchronization. */
export async function savePersonalityTest(user: AppUser, data: PersonalityTestData): Promise<void> {
  await idb.put("settings", { ...data, id: PT_SETTINGS_ID });
  if (isGuestUser(user)) return;
  const token = await getAuthToken();
  if (!token) throw new Error("Your local progress is saved, but your Supabase session is unavailable.");
  await api.request<PersonalityTestData>("/api/personality-progress", {
    method: "PUT",
    headers: { Authorization: "Bearer " + token },
    json: { answers: data.answers, isCompleted: data.isCompleted },
  });
}