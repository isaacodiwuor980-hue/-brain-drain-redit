import { describe, expect, it } from "vitest";
import express from "express";
import request from "node:http";
import { MetricsRegistry, metrics, percentile, routeLabel } from "./latency-metrics";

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

  it("caps route, value, and counter map cardinality to prevent unbounded memory growth", () => {
    const registry = new MetricsRegistry(5, 3);
    for (let i = 0; i < 20; i++) {
      registry.recordRoute(`GET /api/r/${i}`, i, true);
      registry.recordValue(`metric.${i}`, i);
      registry.increment(`counter.${i}`);
    }
    const snap = registry.snapshot();
    expect(Object.keys(snap.routes)).toHaveLength(4); // 3 tracked + OTHER
    expect(snap.routes["OTHER"].count).toBe(17);
    expect(Object.keys(snap.values)).toHaveLength(4);
    expect(snap.values["OTHER"].count).toBe(17);
    expect(Object.keys(snap.counters)).toHaveLength(4);
    expect(snap.counters["OTHER"]).toBe(17);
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

  it("normalizes numeric, UUID, and long hex path segments cleanly without partial-hex corruption", () => {
    expect(routeLabel("GET", "/api/posts/12345?user=abc")).toBe("GET /api/posts/:id");
    expect(routeLabel("GET", "/api/brains/157bb8ab-8f8d-4a59-a087-5ef99e676cf4")).toBe("GET /api/brains/:id");
    expect(routeLabel("GET", "/api/artifacts/0123456789abcdef0123456789abcdef")).toBe("GET /api/artifacts/:id");
    expect(routeLabel("POST", "/api/communities/bdc8cd2a-eab5-446c-af94-806176959885/join")).toBe("POST /api/communities/:id/join");
    expect(routeLabel("POST", "/api/onboarding/start")).toBe("POST /api/onboarding/start");
  });

  it("collapses unmatched 404 scanner URLs in app telemetry instead of storing raw attacker paths", async () => {
    const { default: app } = await import("../app");
    const server = await new Promise<ReturnType<express.Express["listen"]>>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      for (let i = 0; i < 15; i++) {
        await new Promise<void>((resolve, reject) => {
          const req = request.get(
            `http://127.0.0.1:${addr.port}/api/scanner-probe-${i}-${crypto.randomUUID()}`,
            (res) => {
              res.resume();
              res.on("end", () => resolve());
            },
          );
          req.on("error", reject);
        });
      }
      const routeKeys = Object.keys(metrics.snapshot().routes);
      expect(routeKeys.some((k) => k.includes("scanner-probe-"))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
