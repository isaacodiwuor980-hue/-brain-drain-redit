import { idb } from "@/lib/db";
import type { Notification } from "@/lib/types";

/** Leaves the person a notice saying what happened and which rule applied. */
export async function reportModeration(userId: string, circleName: string | undefined, message: string): Promise<void> {
  const notice: Notification = {
    id: crypto.randomUUID(),
    localOwnerId: userId,
    type: "moderation",
    actorName: circleName ? `${circleName} rules` : "Circle rules",
    content: message,
    read: false,
    createdAt: Date.now(),
  };
  // The person already sees the reason on screen, so a failed write is not fatal.
  await idb.putStrict("notifications", notice).catch(() => undefined);
}
