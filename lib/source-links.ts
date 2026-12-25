/**
 * source-links.ts — source-link counting for comments.
 *
 * Extracted from the retired `lib/hive-mind.ts` (F13): `countSourceLinks` was
 * the only piece of that module still imported by live code
 * (`hooks/use-comments.ts`). It stays pure — no IndexedDB, no timers, no
 * network — so importing it can never write anything.
 */

/**
 * Count the number of hyperlinks in a comment body.
 * Only counts http(s) URLs — ftp://, mailto:, javascript: don't match.
 */
export function countSourceLinks(content: string): number {
  if (!content) return 0;
  const matches = content.match(/https?:\/\/[^\s<>"']+/gi);
  if (!matches) return 0;
  let count = 0;
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)\]]+$/, "");
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname) {
        count += 1;
      }
    } catch {
      // Ignore malformed URL-like fragments such as "https://."
    }
  }
  return count;
}
