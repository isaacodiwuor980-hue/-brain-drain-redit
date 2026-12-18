import type { Message } from "./types";

interface MessagePageLike {
  readonly messages: readonly Message[];
}

/**
 * Merge immutable keyset-history pages with the independently refreshed
 * newest page. The newest page wins for duplicate IDs, while older records
 * remain visible and are not used to rewrite the pagination cursor.
 */
export function mergeMessageHistoryPages(
  historyPages: readonly MessagePageLike[],
  latestPage?: MessagePageLike,
): Message[] {
  const byId = new Map<string, Message>();
  for (const page of historyPages) {
    for (const message of page.messages) byId.set(message.id, message);
  }
  if (latestPage) {
    for (const message of latestPage.messages) byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) =>
    a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
