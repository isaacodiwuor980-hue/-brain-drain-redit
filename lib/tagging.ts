import type { TaggedPersonRef } from "./types";

export const MAX_POST_TAGS = 10;
export const MAX_TAG_LENGTH = 40;
export const MAX_MENTIONS_PER_ITEM = 12;

export interface ActiveTagTrigger {
  kind: "mention" | "hashtag";
  query: string;
  startIndex: number;
  endIndex: number;
}

export type RichTextSegment =
  | { type: "text"; value: string }
  | { type: "mention"; value: string; handle: string }
  | { type: "hashtag"; value: string; tag: string };

/** Normalize a single tag/hashtag without leading '#' and enforce length caps. */
export function normalizeTagName(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > MAX_TAG_LENGTH) return null;
  return cleaned;
}

/** Parse comma-delimited or space/#-separated tag entry fields into clean unique tags. */
export function parseTagInputTokens(raw: string): string[] {
  const parts = raw.split(/[,\n]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    // Allow space-separated hashtags like "#react #ts" inside the quick tag field
    const subParts = part.includes("#") ? part.split(/\s+/) : [part];
    for (const sub of subParts) {
      const normalized = normalizeTagName(sub);
      if (!normalized) continue;
      const lower = normalized.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      result.push(normalized);
    }
  }
  return result;
}

/** Merge tag lists case-insensitively while preserving order and cap. */
export function mergeTags(...lists: Array<readonly string[] | undefined>): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      const normalized = normalizeTagName(item);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(normalized);
      if (merged.length >= MAX_POST_TAGS) return merged;
    }
  }
  return merged;
}

/** Extract inline `#hashtag` tokens from free text (ignoring URL fragments). */
export function extractHashtagsFromText(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const segment of splitRichTextSegments(text)) {
    if (segment.type !== "hashtag") continue;
    const normalized = normalizeTagName(segment.tag);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(normalized);
    if (found.length >= MAX_POST_TAGS) break;
  }
  return found;
}

/** Extract inline `@username` handles from free text (ignoring emails). */
export function extractMentionHandlesFromText(text: string): string[] {
  if (!text) return [];
  const handles: string[] = [];
  const seen = new Set<string>();
  for (const segment of splitRichTextSegments(text)) {
    if (segment.type !== "mention") continue;
    const clean = segment.handle.replace(/^@+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    handles.push(clean);
    if (handles.length >= MAX_MENTIONS_PER_ITEM) break;
  }
  return handles;
}

/**
 * Detect whether the caret is inside an `@mention` or `#hashtag` trigger token.
 * Requires the trigger to appear at start-of-string or immediately after whitespace/opening punctuation.
 */
export function detectActiveTagTrigger(value: string, cursorPos: number): ActiveTagTrigger | null {
  if (cursorPos < 1 || cursorPos > value.length) return null;
  const before = value.slice(0, cursorPos);
  const match = /(?:^|[\s([{"'])([@#])([A-Za-z0-9_.-]{0,40})$/.exec(before);
  if (!match) return null;
  const prefixLen = match[0].length - match[1].length - match[2].length;
  const startIndex = before.length - match[0].length + prefixLen;
  return {
    kind: match[1] === "@" ? "mention" : "hashtag",
    query: match[2],
    startIndex,
    endIndex: cursorPos,
  };
}

/**
 * Split plain text into clickable `@mention` and `#hashtag` segments safely.
 * Skips URLs like `https://example.com#section` and email addresses `a@b.com`.
 */
export function splitRichTextSegments(text: string): RichTextSegment[] {
  if (!text) return [];
  const segments: RichTextSegment[] = [];
  // Match either an http(s) URL (preserved verbatim so #fragments aren't parsed as hashtags)
  // or a standalone @handle / #tag token.
  const tokenRegex = /(https?:\/\/[^\s]+)|(?:(^|[\s([{"'])(@([A-Za-z0-9_.-]{2,32})|#([A-Za-z][A-Za-z0-9_-]{0,39}))(?=$|[\s.,!?;:)\]}"']))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match[1]) {
      // URL — leave as plain text (do not tokenize internal #fragment).
      continue;
    }
    const leading = match[2] ?? "";
    const tokenStart = match.index + leading.length;
    if (tokenStart > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, tokenStart) });
    }
    if (match[4]) {
      segments.push({
        type: "mention",
        value: `@${match[4]}`,
        handle: match[4],
      });
    } else if (match[5]) {
      segments.push({
        type: "hashtag",
        value: `#${match[5]}`,
        tag: match[5],
      });
    }
    lastIndex = tokenStart + match[3].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }
  return segments;
}

/** Normalize a username handle (strip leading '@'). */
export function cleanUsernameHandle(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

/** Merge explicit 'Tag people' chips with inline `@mention` tokens resolved against real candidates. */
export function resolveMentionsForContent(
  text: string,
  explicitTagged: readonly TaggedPersonRef[],
  candidates: readonly TaggedPersonRef[],
): TaggedPersonRef[] {
  const result: TaggedPersonRef[] = [];
  const seen = new Set<string>();
  const addRef = (ref: TaggedPersonRef) => {
    const clean = cleanUsernameHandle(ref.username);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      ...(ref.id ? { id: ref.id } : {}),
      username: clean,
      displayName: ref.displayName.trim() || clean,
    });
  };

  for (const tagged of explicitTagged) {
    addRef(tagged);
    if (result.length >= MAX_MENTIONS_PER_ITEM) return result;
  }

  const candidateByHandle = new Map<string, TaggedPersonRef>();
  for (const c of candidates) {
    const clean = cleanUsernameHandle(c.username);
    if (clean) candidateByHandle.set(clean.toLowerCase(), { ...c, username: clean });
  }

  for (const handle of extractMentionHandlesFromText(text)) {
    const matched = candidateByHandle.get(handle.toLowerCase());
    addRef(matched ?? { username: handle, displayName: handle });
    if (result.length >= MAX_MENTIONS_PER_ITEM) break;
  }
  return result;
}
