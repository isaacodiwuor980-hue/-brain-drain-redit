/**
 * Server-side latency/outcome instrumentation (audit experiment E2).
 *
 * Aggregates only: bounded in-memory ring buffers per route label and per
 * named value distribution, percentile summaries on read. No user identity,
 * no timestamps leave this module, no persistence — nothing here creates a
 * per-user history or ranking vector (AGENTS.md TSRG doctrine). The feed
 * path gains NO cache from this instrumentation (E2 guardrail).
 */
export interface BucketSummary {
  count: number;
  errors: number;
  p50: number;
  p95: number;
  p99: number;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[rank] * 10) / 10;
}

class Ring {
  private samples: number[] = [];
  private cursor = 0;
  count = 0;
  errors = 0;

  constructor(private readonly capacity: number) {}

  push(ms: number, ok: boolean): void {
    this.count += 1;
    if (!ok) this.errors += 1;
    if (this.samples.length < this.capacity) {
      this.samples.push(ms);
    } else {
      this.samples[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % this.capacity;
    }
  }

  summary(): BucketSummary {
    return {
      count: this.count,
      errors: this.errors,
      p50: percentile(this.samples, 50),
      p95: percentile(this.samples, 95),
      p99: percentile(this.samples, 99),
    };
  }
}

export class MetricsRegistry {
  private routes = new Map<string, Ring>();
  private values = new Map<string, Ring>();
  private counters = new Map<string, number>();

  constructor(
    private readonly capacity = 500,
    private readonly maxBuckets = 250,
  ) {}

  recordRoute(label: string, ms: number, ok: boolean): void {
    let ring = this.routes.get(label);
    if (!ring) {
      if (this.routes.size >= this.maxBuckets) {
        const method = label.split(" ", 1)[0] || "REQ";
        const overflowLabel = `${method} OTHER`;
        ring = this.routes.get(overflowLabel);
        if (!ring) {
          ring = new Ring(this.capacity);
          this.routes.set(overflowLabel, ring);
        }
      } else {
        ring = new Ring(this.capacity);
        this.routes.set(label, ring);
      }
    }
    ring.push(ms, ok);
  }

  recordValue(name: string, ms: number): void {
    let ring = this.values.get(name);
    if (!ring) {
      const target = this.values.size >= this.maxBuckets ? "OTHER" : name;
      ring = this.values.get(target);
      if (!ring) {
        ring = new Ring(this.capacity);
        this.values.set(target, ring);
      }
    }
    ring.push(ms, true);
  }

  increment(name: string, by = 1): void {
    if (!this.counters.has(name) && this.counters.size >= this.maxBuckets) {
      this.counters.set("OTHER", (this.counters.get("OTHER") ?? 0) + by);
      return;
    }
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): {
    routes: Record<string, BucketSummary>;
    values: Record<string, BucketSummary>;
    counters: Record<string, number>;
  } {
    const routes: Record<string, BucketSummary> = {};
    for (const [k, ring] of this.routes) routes[k] = ring.summary();
    const values: Record<string, BucketSummary> = {};
    for (const [k, ring] of this.values) values[k] = ring.summary();
    return { routes, values, counters: Object.fromEntries(this.counters) };
  }
}

/** Process-wide registry. Aggregates are read via GET /api/metrics/latency. */
export const metrics = new MetricsRegistry();

const UUID_SEGMENT_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_HEX_SEGMENT_RE = /(?<=\/)[0-9a-f]{16,}(?=\/|$)/gi;
const NUMERIC_SEGMENT_RE = /(?<=\/)\d+(?=\/|$)/g;

/** Normalize a request path to a bounded, identity-free route label. */
export function routeLabel(method: string, url: string): string {
  const path = url
    .split("?")[0]
    .replace(UUID_SEGMENT_RE, ":id")
    .replace(LONG_HEX_SEGMENT_RE, ":id")
    .replace(NUMERIC_SEGMENT_RE, ":id")
    .slice(0, 120);
  return `${method} ${path}`;
}
