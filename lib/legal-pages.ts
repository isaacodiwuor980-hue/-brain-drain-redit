import fs from "node:fs";
import path from "node:path";

export const LEGAL_PAGE_FILES: Readonly<Record<string, string>> = Object.freeze({
  "/privacy-policy": "privacy-policy.html",
  "/terms-of-service": "terms-of-service.html",
});

export function resolveLegalPagePath(
  requestPath: string,
  rootDir: string,
  isProduction: boolean,
): string | null {
  if (!Object.prototype.hasOwnProperty.call(LEGAL_PAGE_FILES, requestPath)) {
    return null;
  }
  const filename = LEGAL_PAGE_FILES[requestPath];
  const candidate = path.join(rootDir, isProduction ? "dist" : "public", filename);
  return fs.existsSync(candidate) ? candidate : null;
}
