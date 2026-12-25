export interface CloudBrainVisibility {
  authorId?: string | null;
  isPublic?: boolean;
}

/** Cloud visibility evidence must come from the server projection, not a local owner field. */
export function isPublicCloudBrain(brain: CloudBrainVisibility): boolean {
  return brain.isPublic === true;
}

/** Canonical Supabase Auth UUIDs are the application author IDs. */
export function isOwnedCloudBrain(brain: CloudBrainVisibility, ownerId: string): boolean {
  return typeof brain.authorId === "string" && ownerId.length > 0 &&
    brain.authorId.toLowerCase() === ownerId.toLowerCase();
}
