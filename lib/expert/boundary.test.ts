import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXPERT_INTERVIEW_RELEASE_APPROVED, isExpertInterviewAvailable } from "./release-gate";

const ROOT = path.resolve(import.meta.dirname, "../..");
// "scripts" is offline dev tooling (e.g. scripts/expert/pipeline-proof.ts, the
// phase-2 proof runner) — it is never bundled into the app, so only runtime
// sources are scanned. Tests are excluded below for the same reason.
const SKIP = new Set(["node_modules", "dist", "build", ".git", "coverage", ".cache", "logs", "scripts"]);

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * Runtime files allowed to import lib/expert. Growing this list is exactly
 * the "wiring" the release gate governs — every new surface must be added
 * here deliberately, next to its own gate review.
 */
const ALLOWED_IMPORTERS = new Set(["ExpertInterviewSidebar.tsx", "Dashboard.tsx", "CreateMenu.tsx"]);

describe("expert-interview release interlock", () => {
  it("matches the owner-reviewed state recorded in the gate", () => {
    // Flipped to true on 2026-12-17 by owner instruction (see release-gate.ts
    // header). This assertion pins the constant as deliberate source state:
    // an accidental flip either way fails here and must be a reviewed change.
    expect(EXPERT_INTERVIEW_RELEASE_APPROVED).toBe(true);
    expect(isExpertInterviewAvailable()).toBe(true);
  });

  it("is imported only by the reviewed runtime surfaces", () => {
    const expertDir = path.join(ROOT, "lib", "expert") + path.sep;
    const offenders = sources(ROOT)
      .filter((f) => !f.startsWith(expertDir))
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /from\s+["'][^"']*\/expert(\/[^"']*)?["']/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f))
      .filter((f) => !ALLOWED_IMPORTERS.has(f));
    expect(offenders).toEqual([]);
  });
});
