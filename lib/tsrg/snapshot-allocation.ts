/**
 * Deterministic snapshot-level 70/15/10/5 allocator.
 *
 * Quotas are computed for the whole snapshot, never independently per page.
 * Underfilled pools redistribute to the least-served remaining pool; duplicate
 * post IDs are assigned to their first pool only. This is a selection primitive,
 * not an eligibility check or a live feed implementation.
 */
export const TSRG_BUCKET_WEIGHTS = Object.freeze({
  top: 70,
  rising: 15,
  fairness: 10,
  discovery: 5,
});
export type TsrgBucket = keyof typeof TSRG_BUCKET_WEIGHTS;
export type BucketCandidate = Readonly<{ id: string }>;
export type SnapshotSelection<T extends BucketCandidate> = Readonly<{
  position: number;
  bucket: TsrgBucket;
  candidate: T;
}>;
export type SnapshotQuotas = Readonly<Record<TsrgBucket, number>>;

const BUCKETS = Object.keys(TSRG_BUCKET_WEIGHTS) as TsrgBucket[];

export function calculateSnapshotQuotas(size: number): SnapshotQuotas {
  if (!Number.isSafeInteger(size) || size < 0 || size > 100_000) {
    throw new RangeError("Invalid snapshot size");
  }
  const entries = BUCKETS.map((bucket, order) => {
    const numerator = size * TSRG_BUCKET_WEIGHTS[bucket];
    return {
      bucket,
      order,
      quota: Math.floor(numerator / 100),
      remainder: numerator % 100,
    };
  });
  let remaining = size - entries.reduce((sum, item) => sum + item.quota, 0);
  for (const item of [...entries].sort((a, b) => b.remainder - a.remainder || a.order - b.order)) {
    if (remaining === 0) break;
    item.quota += 1;
    remaining -= 1;
  }
  return Object.fromEntries(entries.map(item => [item.bucket, item.quota])) as SnapshotQuotas;
}

export function allocateSnapshot<T extends BucketCandidate>(
  pools: Readonly<Record<TsrgBucket, readonly T[]>>,
  size: number,
): SnapshotSelection<T>[] {
  const quotas = calculateSnapshotQuotas(size);
  const seen = new Set<string>();
  const available = new Map<TsrgBucket, T[]>();

  for (const bucket of BUCKETS) {
    const rows: T[] = [];
    for (const candidate of pools[bucket]) {
      if (!candidate || typeof candidate.id !== "string" || candidate.id.length === 0) {
        throw new RangeError("Invalid snapshot candidate");
      }
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      rows.push(candidate);
    }
    available.set(bucket, rows);
  }

  const selected = new Map<TsrgBucket, T[]>();
  const offsets = new Map<TsrgBucket, number>();
  for (const bucket of BUCKETS) {
    selected.set(bucket, []);
    offsets.set(bucket, 0);
  }

  for (const bucket of BUCKETS) {
    const count = Math.min(quotas[bucket], available.get(bucket)!.length);
    selected.get(bucket)!.push(...available.get(bucket)!.slice(0, count));
    offsets.set(bucket, count);
  }

  const totalAvailable = [...available.values()].reduce((sum, rows) => sum + rows.length, 0);
  const target = Math.min(size, totalAvailable);
  let selectedCount = [...selected.values()].reduce((sum, rows) => sum + rows.length, 0);

  while (selectedCount < target) {
    const candidates = BUCKETS.filter(bucket => offsets.get(bucket)! < available.get(bucket)!.length);
    if (!candidates.length) break;
    candidates.sort((a, b) => {
      const left = selected.get(a)!.length * TSRG_BUCKET_WEIGHTS[b];
      const right = selected.get(b)!.length * TSRG_BUCKET_WEIGHTS[a];
      return left - right || BUCKETS.indexOf(a) - BUCKETS.indexOf(b);
    });
    const bucket = candidates[0];
    const offset = offsets.get(bucket)!;
    selected.get(bucket)!.push(available.get(bucket)![offset]);
    offsets.set(bucket, offset + 1);
    selectedCount += 1;
  }

  const result: SnapshotSelection<T>[] = [];
  for (const bucket of BUCKETS) {
    for (const candidate of selected.get(bucket)!) {
      result.push({ position: result.length, bucket, candidate });
    }
  }
  return result;
}
