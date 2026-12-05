import { idb } from "@/lib/db";
import { api } from "@/lib/api-client";

// A minimal user shape shared by real Firebase users and local guest users.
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

export const LEGACY_USER_ID = "me";
export const LEGACY_USER_DISPLAY_NAME = "Me";

export function userIdOr(user: AppUser | null, fallback: string = LEGACY_USER_ID): string {
  return user?.uid ?? fallback;
}

export function displayNameOr(user: AppUser | null, fallback: string = LEGACY_USER_DISPLAY_NAME): string {
  if (!user) return fallback;
  return user.displayName?.trim() || user.email?.split("@")[0] || fallback;
}

export interface PersonalityTestData {
  answers: Record<string, number>;
  isCompleted: boolean;
  updatedAt: number;
}

const personalitySettingsId = (uid: string) => `personality-test:${uid}`;
const BFI10_KEYS = ["e1", "e2r", "a1", "a2r", "c1", "c2r", "n1", "n2r", "o1", "o2r"] as const;

function isCompleteBfi10(data: PersonalityTestData): boolean {
  return data.isCompleted &&
    BFI10_KEYS.every(key => Number.isInteger(data.answers[key]) && data.answers[key] >= 1 && data.answers[key] <= 5);
}

interface RemotePersonalityResult {
  responses?: Record<string, number>;
  createdAt?: string;
}

async function getFirebaseIdToken(user: AppUser): Promise<string | null> {
  const { auth } = await import("@/lib/firebase-auth");
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== user.uid) return null;
  return currentUser.getIdToken();
}

/** Read/write the completed BFI-10 record through the authenticated API only. */
async function loadRemotePersonality(user: AppUser): Promise<PersonalityTestData | null> {
  const token = await getFirebaseIdToken(user);
  if (!token) return null;
  const remote = await api.get<RemotePersonalityResult | null>("/api/personality", {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 8_000,
  });
  if (!remote?.responses || !BFI10_KEYS.every(key =>
    Number.isInteger(remote.responses?.[key]) &&
    (remote.responses?.[key] ?? 0) >= 1 &&
    (remote.responses?.[key] ?? 0) <= 5
  )) return null;
  const parsedAt = remote.createdAt ? Date.parse(remote.createdAt) : NaN;
  return {
    answers: remote.responses,
    isCompleted: true,
    updatedAt: Number.isFinite(parsedAt) ? parsedAt : Date.now(),
  };
}

/**
 * Loads local progress immediately. Signed-in users refresh from Supabase in
 * the background; only fully completed BFI-10 records are synced remotely.
 * Partial answers remain device-local so an offline session never loses work.
 */
export async function loadPersonalityTest(user: AppUser): Promise<PersonalityTestData | null> {
  const settingsId = personalitySettingsId(user.uid);
  const local = await idb.get<PersonalityTestData & { id: string }>("settings", settingsId);
  if (isGuestUser(user)) return local || null;

  const refresh = async () => {
    try {
      const remote = await loadRemotePersonality(user);
      if (remote && remote.updatedAt > (local?.updatedAt || 0)) {
        await idb.put("settings", { ...remote, id: settingsId });
      }
      return remote;
    } catch (error) {
      console.warn("Supabase personality sync failed", error);
      return null;
    }
  };

  if (local) {
    void refresh();
    return local;
  }

  const remote = await refresh();
  if (remote) {
    await idb.put("settings", { ...remote, id: settingsId });
    return remote;
  }
  return null;
}

/**
 * Writes IndexedDB first for offline responsiveness. Completed responses are
 * then submitted to the Supabase API using the current Firebase ID token.
 */
export async function savePersonalityTest(user: AppUser, data: PersonalityTestData): Promise<void> {
  const settingsId = personalitySettingsId(user.uid);
  await idb.put("settings", { ...data, id: settingsId });
  if (isGuestUser(user) || !isCompleteBfi10(data)) return;

  try {
    const token = await getFirebaseIdToken(user);
    if (!token) return;
    await api.post("/api/personality/submit", { responses: data.answers }, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 10_000,
    });
  } catch (error) {
    // Keep the local completed result; a later load/retry can reconcile it.
    console.warn("Supabase personality save failed", error);
  }
}
