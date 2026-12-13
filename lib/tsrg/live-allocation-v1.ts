/**
 * Deterministic server-side TSRG allocation primitive.
 *
 * This is a pure snapshot-window allocator, not an authorization boundary and
 * not yet wired to the live feed endpoint. Call only after a trusted server
 * pipeline has verified visibility, Circle membership, both block directions,
 * account standing and moderation. Service-role candidate reads must never
 * happen before that authorization step.
 *
 * The bucket mix is a product allocation target, not a truth or fairness
 * guarantee. Scores are internal ordering inputs; never return them as
 * factual confidence or verified expertise.
 */

export const TSRG_BUCKET_WEIGHTS = Object.freeze({
  top: 70,
  rising: 15,
  fairness: 10,
  discovery: 5,
});

export type TsrgBucket = keyof typeof TSRG_BUCKET_WEIGHTS;
const BUCKETS: readonly TsrgBucket[] = ["top", "rising", "fairness", "discovery"];
const RESERVED_FIRST: readonly TsrgBucket[] = ["discovery", "fairness", "rising", "top"];
const SCORE_SCALE = 1_000_000;

export interface TsrgAllocationCandidate {
  id: string;
  authorId: string;
  topicId: string;
  /** Trusted, reviewed ranking-floor input. This is not a probability of truth. */
  qualityScore: number;
  topScore: number;
  risingScore: number | null;
  /** Non-null only when based on validated, exposure-qualified aggregates. */
  fairnessScore: number | null;
  fairnessQualified: boolean;
  /** Must already respect viewer personalization opt-out and privacy rules. */
  discoveryScore: number | null;
  discoveryQualified: boolean;
  /** Set only after the full server-side content authorization pipeline passes. */
  eligible: boolean;
}

export interface TsrgAllocationOptions {
  windowSize: number;
  /** Stable server-generated seed stored with the feed snapshot. */
  seed: number;
  minQuality: number;
  maxPerAuthor: number;
  maxPerTopic: number;
}

export interface TsrgBucketStats {
  requested: number;
  initiallySelected: number;
  selected: number;
  redistributedIn: number;
  redistributedOut: number;
  underfill: number;
}

export interface TsrgAllocationItem {
  candidate: TsrgAllocationCandidate;
  bucket: TsrgBucket;
  position: number;
  bucketPosition: number;
  /** Fixed-point internal ordering key. Do not expose to clients. */
  rankingKey: number;
}

export interface TsrgAllocationResult {
  items: TsrgAllocationItem[];
  buckets: Record<TsrgBucket, TsrgBucketStats>;
  unfilled: number;
}

type Counts = Record<TsrgBucket, number>;

function emptyCounts(): Counts {
  return { top: 0, rising: 0, fairness: 0, discovery: 0 };
}

function isUnit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0 ||
      value.length > 128 || value !== value.trim()) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

/** Stable FNV-1a tie-breaker; no runtime RNG or cross-page Math.random(). */
function hash32(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function fixedScore(score: number): number {
  return Math.round(score * SCORE_SCALE);
}

/** Largest-remainder allocation with stable top/rising/fairness/discovery ties. */
function allocateWeighted(size: number, active: readonly TsrgBucket[]): Counts {
  const result = emptyCounts();
  if (size === 0 || active.length === 0) return result;

  const totalWeight = active.reduce((sum, bucket) => sum + TSRG_BUCKET_WEIGHTS[bucket], 0);
  const fractions: Array<{ bucket: TsrgBucket; remainder: number }> = [];
  let assigned = 0;

  for (const bucket of active) {
    const exact = size * TSRG_BUCKET_WEIGHTS[bucket] / totalWeight;
    const whole = Math.floor(exact);
    result[bucket] = whole;
    assigned += whole;
    fractions.push({ bucket, remainder: exact - whole });
  }

  fractions.sort((a, b) =>
    b.remainder - a.remainder || BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket),
  );
  for (let i = 0; i < size - assigned; i += 1) {
    result[fractions[i].bucket] += 1;
  }
  return result;
}

/** Exact target quotas for a window, using deterministic largest-remainder rounding. */
export function allocateTsrgQuotas(windowSize: number): Counts {
  if (!Number.isSafeInteger(windowSize) || windowSize < 0 || windowSize > 500) {
    throw new RangeError("Invalid TSRG window size");
  }
  return allocateWeighted(windowSize, BUCKETS);
}

function candidateScore(candidate: TsrgAllocationCandidate, bucket: TsrgBucket): number | null {
  switch (bucket) {
    case "top": return candidate.topScore;
    case "rising": return candidate.risingScore;
    case "fairness": return candidate.fairnessQualified ? candidate.fairnessScore : null;
    case "discovery": return candidate.discoveryQualified ? candidate.discoveryScore : null;
  }
}

function validateCandidate(candidate: TsrgAllocationCandidate, seen: Set<string>): void {
  if (
    !candidate ||
    !validLabel(candidate.id) ||
    seen.has(candidate.id) ||
    !validLabel(candidate.authorId) ||
    !validLabel(candidate.topicId) ||
    !isUnit(candidate.qualityScore) ||
    !isUnit(candidate.topScore) ||
    (candidate.risingScore !== null && !isUnit(candidate.risingScore)) ||
    (candidate.fairnessScore !== null && !isUnit(candidate.fairnessScore)) ||
    (candidate.discoveryScore !== null && !isUnit(candidate.discoveryScore)) ||
    typeof candidate.fairnessQualified !== "boolean" ||
    typeof candidate.discoveryQualified !== "boolean" ||
    typeof candidate.eligible !== "boolean"
  ) {
    throw new RangeError("Invalid or duplicate TSRG allocation candidate");
  }
  seen.add(candidate.id);
}

function canSelect(
  candidate: TsrgAllocationCandidate,
  authorCounts: Map<string, number>,
  topicCounts: Map<string, number>,
  options: TsrgAllocationOptions,
): boolean {
  return (authorCounts.get(candidate.authorId) ?? 0) < options.maxPerAuthor &&
    (topicCounts.get(candidate.topicId) ?? 0) < options.maxPerTopic;
}

/**
 * Allocate one bounded, globally deduplicated snapshot window.
 *
 * Reserved pools are filled first (discovery, fairness, rising, then top) so
 * the top pool cannot consume every candidate before the smaller pools are
 * considered. Any shortage is redistributed across pools that still have
 * eligible, unselected candidates, weighted by their original mix. The final
 * sequence is smoothly interleaved rather than grouped into visible sections.
 */
export function allocateTsrgWindow(
  candidates: readonly TsrgAllocationCandidate[],
  options: TsrgAllocationOptions,
): TsrgAllocationResult {
  if (
    !Array.isArray(candidates) ||
    !Number.isSafeInteger(options.windowSize) || options.windowSize < 0 || options.windowSize > 500 ||
    !Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff ||
    !isUnit(options.minQuality) ||
    !Number.isSafeInteger(options.maxPerAuthor) || options.maxPerAuthor < 1 || options.maxPerAuthor > 500 ||
    !Number.isSafeInteger(options.maxPerTopic) || options.maxPerTopic < 1 || options.maxPerTopic > 500
  ) {
    throw new RangeError("Invalid TSRG allocation options");
  }

  const seen = new Set<string>();
  for (const candidate of candidates) validateCandidate(candidate, seen);

  const eligible = candidates.filter(candidate =>
    candidate.eligible && candidate.qualityScore >= options.minQuality,
  );
  const pools: Record<TsrgBucket, TsrgAllocationCandidate[]> = {
    top: [],
    rising: [],
    fairness: [],
    discovery: [],
  };

  for (const candidate of eligible) {
    for (const bucket of BUCKETS) {
      if (candidateScore(candidate, bucket) !== null) pools[bucket].push(candidate);
    }
  }

  for (const bucket of BUCKETS) {
    pools[bucket].sort((a, b) => {
      const scoreA = fixedScore(candidateScore(a, bucket)!);
      const scoreB = fixedScore(candidateScore(b, bucket)!);
      return scoreB - scoreA ||
        hash32(`${options.seed}:${bucket}:${a.id}`) - hash32(`${options.seed}:${bucket}:${b.id}`) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  }

  const requested = allocateTsrgQuotas(options.windowSize);
  const initial = emptyCounts();
  const selected = emptyCounts();
  const selectedIds = new Set<string>();
  const selectedByBucket: Record<TsrgBucket, TsrgAllocationCandidate[]> = {
    top: [],
    rising: [],
    fairness: [],
    discovery: [],
  };
  const authorCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();

  const pick = (bucket: TsrgBucket, count: number): number => {
    if (count <= 0) return 0;
    let added = 0;
    for (const candidate of pools[bucket]) {
      if (added >= count) break;
      if (selectedIds.has(candidate.id) ||
          !canSelect(candidate, authorCounts, topicCounts, options)) continue;
      selectedIds.add(candidate.id);
      selectedByBucket[bucket].push(candidate);
      authorCounts.set(candidate.authorId, (authorCounts.get(candidate.authorId) ?? 0) + 1);
      topicCounts.set(candidate.topicId, (topicCounts.get(candidate.topicId) ?? 0) + 1);
      selected[bucket] += 1;
      added += 1;
    }
    return added;
  };

  for (const bucket of RESERVED_FIRST) {
    initial[bucket] = pick(bucket, requested[bucket]);
  }

  // Reallocate underfilled quotas only to pools with remaining eligible supply.
  // Recompute after each round because candidates may overlap across pools and
  // author/topic caps can exhaust a pool before its nominal quota is filled.
  while (selectedByBucket.top.length + selectedByBucket.rising.length +
    selectedByBucket.fairness.length + selectedByBucket.discovery.length < options.windowSize) {
    const remaining = options.windowSize - selected.top - selected.rising - selected.fairness - selected.discovery;
    const active = BUCKETS.filter(bucket => pools[bucket].some(candidate =>
      !selectedIds.has(candidate.id) &&
      canSelect(candidate, authorCounts, topicCounts, options),
    ));
    if (active.length === 0) break;

    const extra = allocateWeighted(remaining, active);
    let added = 0;
    for (const bucket of RESERVED_FIRST) {
      added += pick(bucket, extra[bucket]);
    }
    if (added === 0) break;
  }

  const bucketIndices = emptyCounts();
  const currentDeficit = emptyCounts();
  const totalSelected = selected.top + selected.rising + selected.fairness + selected.discovery;
  const interleaved: TsrgAllocationItem[] = [];

  for (let position = 0; position < totalSelected; position += 1) {
    let chosen: TsrgBucket | null = null;
    for (const bucket of BUCKETS) {
      if (bucketIndices[bucket] >= selected[bucket]) continue;
      currentDeficit[bucket] += selected[bucket];
      if (chosen === null || currentDeficit[bucket] > currentDeficit[chosen]) chosen = bucket;
    }
    if (chosen === null) break;
    currentDeficit[chosen] -= totalSelected;
    const bucketPosition = bucketIndices[chosen]++;
    const candidate = selectedByBucket[chosen][bucketPosition];
    interleaved.push({
      candidate,
      bucket: chosen,
      position,
      bucketPosition,
      rankingKey: fixedScore(candidateScore(candidate, chosen)!),
    });
  }

  const stats = {} as Record<TsrgBucket, TsrgBucketStats>;
  for (const bucket of BUCKETS) {
    stats[bucket] = {
      requested: requested[bucket],
      initiallySelected: initial[bucket],
      selected: selected[bucket],
      redistributedIn: Math.max(0, selected[bucket] - requested[bucket]),
      redistributedOut: Math.max(0, requested[bucket] - initial[bucket]),
      underfill: Math.max(0, requested[bucket] - selected[bucket]),
    };
  }

  return {
    items: interleaved,
    buckets: stats,
    unfilled: options.windowSize - interleaved.length,
  };
}
