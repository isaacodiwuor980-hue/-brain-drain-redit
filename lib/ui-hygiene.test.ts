import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("UI safety and accessibility hygiene", () => {
  it("opens external share windows with noopener and noreferrer", () => {
    for (const file of ["RuntimeEngine.tsx", "runtime/BrainChatRuntime.tsx"]) {
      const source = read(file);
      const calls = source.split("window.open(").slice(1).map((call) => call.slice(0, call.indexOf(");") + 2));
      expect(calls.length, file).toBeGreaterThan(0);
      expect(calls.every((call) => call.includes("noopener,noreferrer")), file).toBe(true);
    }
  });

  it("uses component-scoped timers for post-action callbacks", () => {
    for (const file of ["RuntimeEngine.tsx", "runtime/BrainChatRuntime.tsx", "ShareBrainModal.tsx", "ReportBugModal.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("useTimeout");
      expect(source, file).not.toContain("setTimeout(");
    }
  });

  it("labels the icon-only actions touched by this remediation", () => {
    const postCard = read("feed/PostCard.tsx");
    const stories = read("feed/StoriesBar.tsx");
    expect(postCard).toContain('aria-label="Post options"');
    expect(postCard).toContain('aria-label="Open share link"');
    expect(postCard).toContain('aria-label="Copy post link"');
    expect(stories).toContain('aria-label="Run attached Brain"');
  });
});
