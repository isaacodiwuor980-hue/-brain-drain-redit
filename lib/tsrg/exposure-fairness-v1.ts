/**
 * Pure TSRG exposure accounting & fairness qualification primitive (P1 #2).
 *
 * Counts deduplicated, genuine rendered impressions within a bounded cooldown
 * window while honoring explicit personalization/tracking opt-outs. Never reads
 * or emits network traffic, never fabricates impressions, and never penalizes
 * new/low-exposure creators below threshold.
 */

export interface RenderedImpressionEvent {
  viewerId: string;
  postId: string;
  authorId: string;
  renderedAtMs: number;
  dwellMs: number;
  viewerOptedOut?: boolean;
  authorOptedOut?: boolean;
}

export interface FairnessQualificationInput {
  postId: string;
  authorId: string;
  authorOptedOut?: boolean;
  impressions: readonly RenderedImpressionEvent[];
  nowMs: number;
  /** Cooldown inside which repeat refreshes by one viewer count once. */
  dedupeWindowMs?: number;
  /** Minimum dwell milliseconds to count as a genuine rendered impression. */
  minDwellMs?: number;
  /** Minimum genuine unique-viewer impressions before fairness adjustment applies. */
  minUniqueImpressions?: number;
  /** Target exposure floor at which fairness boost tapers to zero. */
  targetUniqueImpressions?: number;
}

export interface FairnessQualificationResult {
  postId: string;
  uniqueGenuineImpressions: number;
  suppressedOptOutCount: number;
  suppressedRefreshCount: number;
  fairnessQualified: boolean;
  fairnessScore: number | null;
}

const DEFAULT_DEDUPE_WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_MIN_DWELL_MS = 600;
const DEFAULT_MIN_UNIQUE_IMPRESSIONS = 1;
const DEFAULT_TARGET_UNIQUE_IMPRESSIONS = 50;

export function computeFairnessQualification(
  input: FairnessQualificationInput,
): FairnessQualificationResult {
  if (!input.postId?.trim() || !input.authorId?.trim() || !Number.isFinite(input.nowMs) || input.nowMs < 0) {
    throw new RangeError("Invalid fairness qualification input");
  }

  const dedupeWindowMs = input.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  const minDwellMs = input.minDwellMs ?? DEFAULT_MIN_DWELL_MS;
  const minUniqueImpressions = input.minUniqueImpressions ?? DEFAULT_MIN_UNIQUE_IMPRESSIONS;
  const targetUniqueImpressions = input.targetUniqueImpressions ?? DEFAULT_TARGET_UNIQUE_IMPRESSIONS;

  if (
    !Number.isFinite(dedupeWindowMs) || dedupeWindowMs <= 0 ||
    !Number.isFinite(minDwellMs) || minDwellMs < 0 ||
    !Number.isInteger(minUniqueImpressions) || minUniqueImpressions < 1 ||
    !Number.isInteger(targetUniqueImpressions) || targetUniqueImpressions <= minUniqueImpressions
  ) {
    throw new RangeError("Invalid fairness thresholds");
  }

  if (input.authorOptedOut) {
    return {
      postId: input.postId,
      uniqueGenuineImpressions: 0,
      suppressedOptOutCount: input.impressions.length,
      suppressedRefreshCount: 0,
      fairnessQualified: false,
      fairnessScore: null,
    };
  }

  const ordered = [...input.impressions]
    .filter((ev) => ev.postId === input.postId && ev.authorId === input.authorId)
    .sort((a, b) => a.renderedAtMs - b.renderedAtMs);

  let suppressedOptOutCount = 0;
  let suppressedRefreshCount = 0;
  let uniqueGenuineImpressions = 0;
  const lastCountedByViewer = new Map<string, number>();

  for (const event of ordered) {
    if (!Number.isFinite(event.renderedAtMs) || !Number.isFinite(event.dwellMs) || event.renderedAtMs > input.nowMs) {
      throw new RangeError("Invalid impression timestamp or dwell");
    }
    if (event.viewerOptedOut || event.authorOptedOut) {
      suppressedOptOutCount += 1;
      continue;
    }
    if (!event.viewerId?.trim() || event.viewerId === input.authorId || event.dwellMs < minDwellMs) {
      continue;
    }
    const previousMs = lastCountedByViewer.get(event.viewerId);
    if (previousMs !== undefined && event.renderedAtMs - previousMs < dedupeWindowMs) {
      suppressedRefreshCount += 1;
      continue;
    }
    lastCountedByViewer.set(event.viewerId, event.renderedAtMs);
    uniqueGenuineImpressions += 1;
  }

  if (uniqueGenuineImpressions < minUniqueImpressions || uniqueGenuineImpressions >= targetUniqueImpressions) {
    return {
      postId: input.postId,
      uniqueGenuineImpressions,
      suppressedOptOutCount,
      suppressedRefreshCount,
      fairnessQualified: uniqueGenuineImpressions < minUniqueImpressions,
      fairnessScore: uniqueGenuineImpressions < minUniqueImpressions ? 1 : null,
    };
  }

  const ratio =
    (targetUniqueImpressions - uniqueGenuineImpressions) /
    (targetUniqueImpressions - minUniqueImpressions);
  const fairnessScore = Math.max(0, Math.min(1, ratio));

  return {
    postId: input.postId,
    uniqueGenuineImpressions,
    suppressedOptOutCount,
    suppressedRefreshCount,
    fairnessQualified: true,
    fairnessScore,
  };
}
