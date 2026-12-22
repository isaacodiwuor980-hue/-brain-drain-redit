import type { Conversation, Message } from "./types";

export const LEGACY_SELF_ID = "me";
export const MAX_MESSAGE_CONTENT_LENGTH = 5_000;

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

export function selfSenderId(ownerId: string | null | undefined): string {
  return ownerId?.trim() || LEGACY_SELF_ID;
}

export function otherParticipantId(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string | null {
  if (!participantIds) return null;
  return participantIds.find((id) => typeof id === "string" && id.trim() !== "" && !isSelfId(id, ownerId)) ?? null;
}

export function isOwnMessage(
  message: Pick<Message, "isOwn" | "senderId">,
  ownerId: string | null | undefined,
): boolean {
  if (typeof message.isOwn === "boolean") return message.isOwn;
  return isSelfId(message.senderId, ownerId);
}

export function participantInitials(
  participantIds: readonly string[] | undefined,
  ownerId: string | null | undefined,
): string {
  const other = otherParticipantId(participantIds, ownerId);
  return other ? other.substring(0, 2).toUpperCase() : "??";
}

export function localParticipantIds(ownerId: string | null | undefined, otherId: string): string[] {
  return [selfSenderId(ownerId), otherId];
}

export type LocalConversationIdentity = {
  participantIds: Conversation["participantIds"];
};
