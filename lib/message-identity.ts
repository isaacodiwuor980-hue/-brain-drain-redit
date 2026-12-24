import type { Conversation, Message } from "@/lib/types";

export const LEGACY_SELF_ID = "me";
export const MAX_MESSAGE_CONTENT_LENGTH = 5000;

export function exceedsMessageContentLimit(content: string): boolean {
  return content.length > MAX_MESSAGE_CONTENT_LENGTH;
}

function selfIds(ownerId: string | null | undefined): string[] {
  const owner = ownerId?.trim();
  return owner && owner !== LEGACY_SELF_ID ? [owner, LEGACY_SELF_ID] : [LEGACY_SELF_ID];
}

export function isSelfId(id: string, ownerId: string | null | undefined): boolean {
  return selfIds(ownerId).includes(id);
}

/** Use the active local/Supabase account ID as the sender identity. */
export function selfSenderId(ownerId: string | null | undefined): string {
  if (!ownerId) throw new Error("An active account owner is required to send a local message.");
  return ownerId;
}

/** A local conversation contains the real owner plus its user-entered label. */
export function localParticipantIds(ownerId: string | null | undefined, otherParticipantId: string): string[] {
  if (!ownerId) throw new Error("An active account owner is required to create a local conversation.");
  const label = otherParticipantId.trim();
  if (!label) throw new Error("A conversation label is required.");
  return [ownerId, label];
}

/** Resolve the peer in both current owner-ID and legacy "me" conversations. */
export function otherParticipantId(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string | null {
  if (!participantIds) return null;
  return participantIds.find((id) => typeof id === "string" && id.trim() !== "" && !isSelfId(id, ownerId)) ?? null;
}

export function participantInitials(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string {
  const other = otherParticipantId(participantIds, ownerId);
  return other ? other.substring(0, 2).toUpperCase() : "??";
}

/** Explicit server ownership wins; legacy local messages remain on the right. */
export function isOwnMessage(message: Pick<Message, "senderId" | "isOwn">, ownerId: string | null | undefined): boolean {
  if (typeof message.isOwn === "boolean") return message.isOwn;
  return isSelfId(message.senderId, ownerId);
}

export type LocalConversationIdentity = {
  participantIds: Conversation["participantIds"];
};
