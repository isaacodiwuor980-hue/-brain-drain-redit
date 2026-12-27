import { readFile } from "node:fs/promises";
import type { RequestHandler } from "express";
import { injectStyleNonces } from "./csp";

/**
 * Serve the current production HTML rather than a boot-time snapshot.
 *
 * Vite replaces dist/ during a rebuild. A server that caches index.html can
 * then reference hashed assets that no longer exist, producing a blank app.
 * Reading the small HTML document per request keeps a running preview aligned
 * with the assets currently on disk. If a rebuild has temporarily removed the
 * file, fail with an actionable response instead of throwing or serving stale
 * HTML.
 */
export function createProductionIndexHandler(indexHtmlPath: string): RequestHandler {
  return async (_req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    let html: string;
    try {
      html = await readFile(indexHtmlPath, "utf8");
    } catch {
      res
        .status(503)
        .type("text/plain")
        .send("Production build is temporarily unavailable. Please try again shortly.");
      return;
    }
    res.send(injectStyleNonces(html, String(res.locals.cspNonce ?? "")));
  };
}
