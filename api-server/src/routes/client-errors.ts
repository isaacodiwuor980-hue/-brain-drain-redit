import { Router, type IRouter } from "express";

const router: IRouter = Router();

// Deliberately fail-closed with 403 (F11): there is no support egress in this
// build. The client's ReportBugModal stores reports in localStorage only and
// tells the user so; nothing is sent to this endpoint. Untrusted messages,
// stacks, paths and source URLs may contain private content or vote data, so
// ingestion stays paused until a privacy-reviewed support pipeline exists.
// This does not protect request bodies in upstream proxies or older servers.
router.post("/client-errors", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(403).json({ error: "Client error reporting unavailable" });
});

export default router;
