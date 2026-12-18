import type { Conversation, Message } from "./types";

/**
 * Identity helpers for the Messages page (F10).
 *
 * Two shapes meet on this page:
 *  - shared conversations/messages come from the server, which rewrites the
 *    viewer's own id/username to the literal `"me"` (api-server/src/routes/
 *    messages.ts) and adds `isOwn`;
 *  - local, on-device records are owner-scoped through `localOwnerId` and are
 *    stamped with the active account's id by `pages/MessagesPage.tsx`.
 *
 * Legacy local rows may still carry `"me"` as their sender/participant id, so
 * `"me"` is always treated as the viewer alongside the real owner id.
 */

export const LEGACY_SELF_ID = "me";

/**
 * Maximum message length. Matches the shared server schema
 * (`api-server/src/routes/messages.ts`: `z.string().trim().min(1).max(5_000)`),
 * so a local message that passes here would also survive shared mode.
 */
export const MAX_MESSAGE_CONTENT_LENGTH = 5_000;

/** True when `content` exceeds the message length cap. */
export function exceedsMessageContentLimit(content: string): boolean {
  return content.length > MAX_MESSAGE_CONTENT_LENGTH;
}

function selfIds(ownerId: string | null | undefined): string[] {
  const owner = ownerId?.trim();
  return owner && owner !== LEGACY_SELF_ID ? [owner, LEGACY_SELF_ID] : [LEGACY_SELF_ID];
}

/** True when `id` identifies the active account (real id or the legacy sentinel). */
export function isSelfId(id: string, ownerId: string | null | undefined): boolean {
  return selfIds(ownerId).includes(id);
}

/**
 * The id a locally authored message or conversation should be stamped with:
 * the active account's real id when there is one, otherwise the legacy
 * `"me"` sentinel (which `useMessages` still rejects on write without an owner).
 */
export function selfSenderId(ownerId: string | null | undefined): string {
  const owner = ownerId?.trim();
  return owner || LEGACY_SELF_ID;
}

/** The other participant's id/label for a 1:1 conversation, or null. */
export function otherParticipantId(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string | null {
  if (!participantIds) return null;
  return participantIds.find((id) => typeof id === "string" && id.trim() !== "" && !isSelfId(id, ownerId)) ?? null;
}

/**
 * Whether a message was sent by the active account. Server messages carry an
 * explicit `isOwn` flag; local rows fall back to their sender id.
 */
export function isOwnMessage(
  message: Pick<Message, "isOwn" | "senderId">,
  ownerId: string | null | undefined,
): boolean {
  if (typeof message.isOwn === "boolean") return message.isOwn;
  return isSelfId(message.senderId, ownerId);
}

/** Initials shown in an avatar for the other participant, or `"??"`. */
export function participantInitials(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string {
  const other = otherParticipantId(participantIds, ownerId);
  return other ? other.substring(0, 2).toUpperCase() : "??";
}

/**
 * Build the participant id list for a new local 1:1 conversation. The active
 * account is recorded under its real id (never a hardcoded `"me"`).
 */
export function localParticipantIds(
  ownerId: string | null | undefined,
  otherId: string,
): string[] {
  return [selfSenderId(ownerId), otherId];
}

/** Exposed for callers that need the conversation shape helper. */
export type LocalConversationIdentity = {
  participantIds: Conversation["participantIds"];
};
