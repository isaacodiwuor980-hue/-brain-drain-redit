import type { Brain } from "./types";

export type LocalBrainRecord = Brain & { __cloudMetadataOnly?: boolean };

/**
 * A browser IndexedDB Brain is editable/visible in account-local tools only
 * when its owner marker matches the active account. A cloud metadata stub is
 * never considered a locally owned Brain.
 */
export function isOwnedLocalBrain(
  brain: LocalBrainRecord | null | undefined,
  ownerId: string | null | undefined,
): brain is LocalBrainRecord & { localOwnerId: string } {
  return Boolean(
    ownerId &&
    brain &&
    brain.localOwnerId === ownerId &&
    brain.__cloudMetadataOnly !== true,
  );
}

/** Links are allowed only between two distinct Brains owned by this account. */
export function canLinkLocalBrains(
  source: LocalBrainRecord | null | undefined,
  target: LocalBrainRecord | null | undefined,
  ownerId: string | null | undefined,
): boolean {
  return isOwnedLocalBrain(source, ownerId) &&
    isOwnedLocalBrain(target, ownerId) &&
    source.id !== target.id;
}
