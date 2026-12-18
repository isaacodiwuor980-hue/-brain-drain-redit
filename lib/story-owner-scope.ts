export interface StoryOwnerRecord {
  id: string;
  userId: string;
  expiresAt: number;
}

/** Return IDs of Stories whose 24-hour publication window has ended or is invalid. */
export function expiredStoryIds<T extends StoryOwnerRecord>(
  stories: T[],
  now: number = Date.now(),
): string[] {
  return stories
    .filter((story) => !Number.isFinite(story.expiresAt) || story.expiresAt <= now)
    .map((story) => story.id);
}

/** Local Stories are private to the account that created them on this device. */
export function storiesForOwner<T extends StoryOwnerRecord>(
  stories: T[],
  ownerId: string | null | undefined,
  now: number = Date.now(),
): T[] {
  if (!ownerId) return [];
  return stories.filter(
    (story) =>
      story.userId === ownerId &&
      Number.isFinite(story.expiresAt) &&
      story.expiresAt > now,
  );
}
