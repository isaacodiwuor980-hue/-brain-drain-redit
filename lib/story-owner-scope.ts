export interface StoryOwnerRecord {
  userId: string;
  expiresAt: number;
}

/** Local Stories are private to the account that created them on this device. */
export function storiesForOwner<T extends StoryOwnerRecord>(
  stories: T[],
  ownerId: string | null | undefined,
  now: number = Date.now(),
): T[] {
  if (!ownerId) return [];
  return stories.filter((story) => story.userId === ownerId && story.expiresAt > now);
}
