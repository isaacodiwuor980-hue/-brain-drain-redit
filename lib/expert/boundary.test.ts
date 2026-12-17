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

describe("expert-interview release interlock", () => {
  it("is hard-disabled in source", () => {
    expect(EXPERT_INTERVIEW_RELEASE_APPROVED).toBe(false);
    expect(isExpertInterviewAvailable()).toBe(false);
  });

  it("is not imported by any runtime code outside lib/expert", () => {
    const expertDir = path.join(ROOT, "lib", "expert") + path.sep;
    const offenders = sources(ROOT)
      .filter((f) => !f.startsWith(expertDir))
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /from\s+["'][^"']*\/expert(\/[^"']*)?["']/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
