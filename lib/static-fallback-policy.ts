/**
 * Static-fallback policy for the production SPA host (deep-debug 2026-12-18).
 *
 * The SPA catch-all must serve index.html for ROUTES but return a clean 404
 * for missing STATIC ASSETS. Without this split, a stale client requesting a
 * deleted content-hashed chunk after a deploy receives a 200 HTML body — the
 * browser reports "Unexpected token '<'" MIME confusion instead of a 404 the
 * app can recover from (force reload). Real files never reach this check:
 * express.static serves them first; this only classifies FALLTHROUGH paths.
 *
 * Route shapes are verified dot-free (App.tsx: /search, /missions, /profile,
 * /topics/:id, /onboarding/* …), so extension matching cannot shadow a route.
 */

/** File extensions that only ever name static assets (Vite output + public/). */
const ASSET_EXTENSIONS =
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|otf|mp3|mp4|webm|wasm|webmanifest|txt|xml|json|pdf)$/i;

/**
 * True when a fallthrough request is for a static asset that does not exist
 * and must 404 instead of receiving the HTML shell.
 */
export function isMissingAssetRequest(path: string): boolean {
  // Everything under the hashed-asset directory is an asset by definition.
  if (path === "/assets" || path.startsWith("/assets/")) return true;
  // Root-level files with asset extensions (sw-killer.js, favicon.svg,
  // manifest.webmanifest, robots.txt, …). Single segment only: multi-segment
  // paths like /.well-known/assetlinks.json stay SPA-eligible when missing.
  if (/^\/[^/]+$/.test(path) && ASSET_EXTENSIONS.test(path)) return true;
  return false;
}
