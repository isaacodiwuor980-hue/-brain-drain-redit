/**
 * Authorized multi-bucket TSRG snapshot candidate pipeline (W2).
 *
 * Strictly separates authorization from ranking/allocation: every candidate
 * must carry explicit verification that the central server content-access
 * check (visibility, Circle membership, bilateral blocks, moderation standing)
 * already approved it for this viewer. Unchecked or denied candidates cause
 * the pipeline to fail closed.
 */
import {
  allocateTsrgWindow,
  type TsrgAllocationCandidate,
  type TsrgAllocationOptions,
  type TsrgAllocationResult,
  type TsrgBucket,
} from "./live-allocation-v1";

export const TSRG_MULTI_BUCKET_ALLOCATOR_VERSION = "multi_bucket_v1";

export interface AuthorizedCandidateRecord {
  id: string;
  authorId: string;
  topicId: string;
  qualityScore: number;
  topScore: number;
  risingScore: number | null;
  fairnessScore: number | null;
  fairnessQualified: boolean;
  discoveryScore: number | null;
  discoveryQualified: boolean;
  /** Result of central content authorization for the active viewer. */
  authorizationChecked: boolean;
  authorizationAllowed: boolean;
}

export interface AuthorizedTsrgSnapshot {
  allocatorVersion: typeof TSRG_MULTI_BUCKET_ALLOCATOR_VERSION;
  viewerId: string;
  allocation: TsrgAllocationResult;
  bucketCounts: Record<TsrgBucket, number>;
  authorizedCandidateIds: string[];
}

export function buildAuthorizedTsrgSnapshot(
  viewerId: string,
  records: readonly AuthorizedCandidateRecord[],
  options: TsrgAllocationOptions,
): AuthorizedTsrgSnapshot {
  if (!viewerId || typeof viewerId !== "string" || viewerId.trim().length === 0) {
    throw new RangeError("Viewer identity is required for TSRG snapshot assembly");
  }

  for (const record of records) {
    if (!record.authorizationChecked) {
      throw new Error(`Unverified TSRG candidate rejected: ${record.id}`);
    }
  }

  const eligibleCandidates: TsrgAllocationCandidate[] = records
    .filter((record) => record.authorizationAllowed)
    .map((record) => ({
      id: record.id,
      authorId: record.authorId,
      topicId: record.topicId,
      qualityScore: record.qualityScore,
      topScore: record.topScore,
      risingScore: record.risingScore,
      fairnessScore: record.fairnessScore,
      fairnessQualified: record.fairnessQualified,
      discoveryScore: record.discoveryScore,
      discoveryQualified: record.discoveryQualified,
      eligible: true,
    }));

  const allocation = allocateTsrgWindow(eligibleCandidates, options);
  const bucketCounts: Record<TsrgBucket, number> = {
    top: allocation.buckets.top.selected,
    rising: allocation.buckets.rising.selected,
    fairness: allocation.buckets.fairness.selected,
    discovery: allocation.buckets.discovery.selected,
  };

  return {
    allocatorVersion: TSRG_MULTI_BUCKET_ALLOCATOR_VERSION,
    viewerId,
    allocation,
    bucketCounts,
    authorizedCandidateIds: allocation.items.map((item) => item.candidate.id),
  };
}
