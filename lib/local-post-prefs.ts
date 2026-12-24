import { safeStorage } from "./safe-storage";

export const HIDDEN_POSTS_STORAGE_KEY = "brainDrain_hiddenPosts";
export const REPORTED_POSTS_STORAGE_KEY = "brainDrain_reportedPosts";
export const HIDDEN_POSTS_CHANGED_EVENT = "bd:hidden-posts-changed";
const MAX_STORED_IDS = 500;

/**
 * Safely parse a JSON string array from localStorage.
 * Returns [] on missing, malformed, non-array, or blocked storage.
 */
export function readStringArrayStorage(key: string, maxItems = MAX_STORED_IDS): string[] {
  const raw = safeStorage.getItem(key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
      if (out.length >= maxItems) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeStringArrayStrict(key: string, values: string[]): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(values));
    return true;
  } catch {
    return false;
  }
}

export function readHiddenPostIds(): Set<string> {
  return new Set(readStringArrayStorage(HIDDEN_POSTS_STORAGE_KEY));
}

function appendUniqueLocalId(
  key: string,
  postId: string,
  maxItems = MAX_STORED_IDS,
): { ok: boolean; added: boolean } {
  if (typeof postId !== "string" || postId.length === 0) {
    return { ok: false, added: false };
  }
  const existing = readStringArrayStorage(key, maxItems);
  if (existing.includes(postId)) {
    return { ok: true, added: false };
  }
  const next = [...existing, postId].slice(-maxItems);
  const ok = writeStringArrayStrict(key, next);
  return { ok, added: ok };
}

export function hidePostLocally(postId: string): { ok: boolean; added: boolean } {
  const result = appendUniqueLocalId(HIDDEN_POSTS_STORAGE_KEY, postId);
  if (result.ok && result.added && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(HIDDEN_POSTS_CHANGED_EVENT, { detail: { postId } }));
  }
  return result;
}

export function reportPostLocally(postId: string): { ok: boolean; added: boolean } {
  return appendUniqueLocalId(REPORTED_POSTS_STORAGE_KEY, postId);
}
