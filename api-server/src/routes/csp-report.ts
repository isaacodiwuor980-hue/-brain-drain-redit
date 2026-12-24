import express, { Router, type IRouter } from "express";
import { summarizeCspReport } from "../lib/csp-report";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// CSP violation telemetry (M-2/E7). Privacy doctrine from /client-errors:
// never log untrusted payloads raw. Only the bounded, origin-sanitized
// summary from summarizeCspReport is emitted — directive + disposition +
// origins, no URLs with query strings, no user content.
const parseCspReport = express.json({
  limit: "32kb",
  type: ["application/csp-report", "application/reports+json", "application/json"],
});

router.post("/csp-report", parseCspReport, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const summary = summarizeCspReport(req.body);
  if (summary) {
    logger.warn({ csp: summary }, "csp violation (report-only)");
  } else {
    logger.warn({ csp: { directive: "unparsed" } }, "csp violation (unparseable report)");
  }
  res.status(204).end();
});

router.all("/csp-report", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(405).json({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" });
});

export default router;
