/**
 * The two matching signals only the browser can supply: approximate location
 * (on the user's tap) and the hours they are active. Both are for people who
 * opted into mutual matching; the server checks that again.
 */
import { env } from "@/lib/env";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { cleanDna, cleanLanguages, type MatchPreferences } from "@/lib/mutual-match/preferences";

async function postSignal(ownerId: string, path: "geo" | "activity", body: unknown): Promise<boolean> {
  const token = await getVerifiedAuthToken(ownerId);
  const res = await fetchWithTimeout(`${env.apiBaseUrl ?? ""}/api/matches/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  void res.body?.cancel?.().catch(() => undefined);
  return res.ok;
}

const hourKey = (ownerId: string) => `match-activity:${ownerId}`;

/** Counts the current UTC hour once per browser. Never throws: it is background work. */
export async function recordActivityHour(ownerId: string, now = new Date()): Promise<void> {
  const slot = now.toISOString().slice(0, 13);
  try {
    if (localStorage.getItem(hourKey(ownerId)) === slot) return;
  } catch { /* storage blocked: still record */ }
  try {
    if (!(await postSignal(ownerId, "activity", { hour: now.getUTCHours() }))) return;
    localStorage.setItem(hourKey(ownerId), slot);
  } catch { /* offline or storage blocked: the next visit retries */ }
}

/** About 100 m: the server only keeps map cells, so finer precision is never needed. */
const round = (value: number) => Math.round(value * 1000) / 1000;

export async function shareApproximateLocation(ownerId: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    throw new Error("This browser cannot share a location.");
  }
  const position = await new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, (error) => {
      reject(new Error(error.code === 1
        ? "Location permission was declined. Allow it in your browser settings to use it."
        : "Your location could not be read. Try again."));
    }, { enableHighAccuracy: false, timeout: 15_000, maximumAge: 10 * 60_000 });
  });
  const saved = await postSignal(ownerId, "geo", {
    lat: round(position.coords.latitude),
    lng: round(position.coords.longitude),
  });
  if (!saved) throw new Error("Your location could not be saved. Try again.");
}

async function preferencesRequest(ownerId: string, body?: MatchPreferences): Promise<MatchPreferences | null> {
  try {
    const token = await getVerifiedAuthToken(ownerId);
    const res = await fetchWithTimeout(`${env.apiBaseUrl ?? ""}/api/matches/preferences`, {
      method: body ? "PUT" : "GET",
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<MatchPreferences>;
    return { languages: cleanLanguages(data.languages), dna: cleanDna(data.dna) };
  } catch {
    return null;
  }
}

export const fetchMatchPreferences = (ownerId: string) => preferencesRequest(ownerId);
export const saveMatchPreferences = (ownerId: string, value: MatchPreferences) => preferencesRequest(ownerId, value);
