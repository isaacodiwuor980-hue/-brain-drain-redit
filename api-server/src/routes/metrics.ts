import { Router, type IRouter } from "express";
import { metrics } from "../lib/latency-metrics";

const router: IRouter = Router();

// E2: read-only aggregate latency/outcome metrics. Identity-free by
// construction (latency-metrics.ts keeps only bounded aggregates).
router.get("/metrics/latency", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(metrics.snapshot());
});

export default router;
