import { safeStorage } from "./safe-storage";

export const LEGACY_RECENT_SEARCHES_KEY = "brain-builder-recent-searches";
export const RECENT_SEARCHES_KEY_PREFIX = "brain-builder-recent-searches:";
export const MAX_RECENT_SEARCHES = 10;
export const MAX_RECENT_SEARCH_LENGTH = 200;

export function recentSearchesKey(ownerId: string): string {
  return `${RECENT_SEARCHES_KEY_PREFIX}${encodeURIComponent(ownerId)}`;
}

/** Accept only a bounded array of non-empty strings; malformed shapes become empty. */
export function normalizeRecentSearches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= MAX_RECENT_SEARCH_LENGTH);
  return [...new Set(normalized)].slice(0, MAX_RECENT_SEARCHES);
}

export function parseRecentSearches(raw: string | null): string[] {
  if (!raw) return [];
  try {
    return normalizeRecentSearches(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function loadRecentSearches(ownerId: string | null | undefined): string[] {
  if (!ownerId) return [];
  return parseRecentSearches(safeStorage.getItem(recentSearchesKey(ownerId)));
}

export function saveRecentSearches(
  ownerId: string | null | undefined,
  value: unknown,
): string[] {
  const values = normalizeRecentSearches(value);
  // The old browser-wide value must never become a fallback for another account.
  safeStorage.removeItem(LEGACY_RECENT_SEARCHES_KEY);
  if (!ownerId) return values;
  safeStorage.setItem(recentSearchesKey(ownerId), JSON.stringify(values));
  return values;
}

/** Remove one account's recents and always remove the legacy browser-wide key. */
export function clearRecentSearches(ownerId?: string | null): void {
  if (ownerId) safeStorage.removeItem(recentSearchesKey(ownerId));
  safeStorage.removeItem(LEGACY_RECENT_SEARCHES_KEY);
}
