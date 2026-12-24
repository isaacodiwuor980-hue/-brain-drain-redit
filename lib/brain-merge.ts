import type { Brain } from "./types";

/**
 * Keep local edits until versioned conflict resolution is available, while
 * making the provenance of every cloud-only row explicit. A cloud response
 * must never become editable device-local data merely because it was merged
 * into a query result. An ID collision still prefers the verified local row.
 */
export function mergeCloudWithLocal(cloudBrains: Brain[], localBrains: Brain[]): Brain[] {
  const localById = new Map(localBrains.map((brain) => [brain.id, brain]));
  const cloudIds = new Set(cloudBrains.map((brain) => brain.id));
  const cloudOnly = cloudBrains.map((brain) => ({
    ...brain,
    __cloudMetadataOnly: true as const,
  }));
  return [
    ...cloudOnly.map((brain) => localById.get(brain.id) ?? brain),
    ...localBrains.filter((brain) => !cloudIds.has(brain.id)),
  ];
}
