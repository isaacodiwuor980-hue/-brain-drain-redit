import type { Brain } from "./types";
import { isOwnedLocalBrain as isOwnedLocalRecord } from "./local-record-policy";

export type LocalBrainRecord = Brain & { __cloudMetadataOnly?: boolean };

/**
 * Use the same fail-closed local-record policy as Library and the editor.
 * Cloud stubs, malformed rows and records without a verified owner are never
 * treated as editable local Brains.
 */
export function isOwnedLocalBrain(
  brain: LocalBrainRecord | null | undefined,
  ownerId: string | null | undefined,
): brain is LocalBrainRecord & { localOwnerId: string } {
  if (!brain) return false;
  return isOwnedLocalRecord(brain, ownerId);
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
