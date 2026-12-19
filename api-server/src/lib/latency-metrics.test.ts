import { describe, expect, it } from "vitest";
import { MetricsRegistry, percentile, routeLabel } from "./latency-metrics";

describe("latency metrics (E2)", () => {
  it("computes bounded percentiles", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it("aggregates per-route summaries and bounds the sample ring", () => {
    const registry = new MetricsRegistry(3);
    for (const ms of [1, 2, 3, 4, 5]) registry.recordRoute("GET /api/feed", ms, true);
    registry.recordRoute("GET /api/feed", 999, false);
    const summary = registry.snapshot().routes["GET /api/feed"];
    expect(summary.count).toBe(6);
    expect(summary.errors).toBe(1);
    expect(summary.p50).toBeGreaterThanOrEqual(3);
    expect(summary.p99).toBeGreaterThanOrEqual(3);
  });

  it("keeps value distributions and counters with no identity fields", () => {
    const registry = new MetricsRegistry();
    registry.recordValue("onboarding.time_to_first_brain", 1234);
    registry.increment("onboarding.started");
    registry.increment("onboarding.started");
    const snap = registry.snapshot();
    expect(snap.values["onboarding.time_to_first_brain"].p50).toBe(1234);
    expect(snap.counters["onboarding.started"]).toBe(2);
    expect(JSON.stringify(snap)).not.toMatch(/user|email|voter/i);
  });

  it("normalizes route labels without identities or query strings", () => {
    expect(routeLabel("GET", "/api/posts/12345?user=abc")).toBe("GET /api/posts/:id");
    expect(routeLabel("POST", "/api/onboarding/start")).toBe("POST /api/onboarding/start");
  });
});
