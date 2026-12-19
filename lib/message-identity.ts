import type { Message } from "@/lib/types";

export const MAX_MESSAGE_CONTENT_LENGTH = 5000;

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
  participantIds: readonly string[],
  ownerId: string | null | undefined,
): string | null {
  return participantIds.find((id) => id !== ownerId && id !== "me") ?? null;
}

/** Explicit server ownership wins; legacy local messages remain on the right. */
export function isOwnMessage(message: Pick<Message, "senderId" | "isOwn">, ownerId: string | null | undefined): boolean {
  if (typeof message.isOwn === "boolean") return message.isOwn;
  return Boolean(ownerId && message.senderId === ownerId) || message.senderId === "me";
}
