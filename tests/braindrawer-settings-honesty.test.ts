import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Strip comments so explanatory prose cannot trip the source assertions.
const raw = readFileSync(new URL("../BrainDrawer.tsx", import.meta.url), "utf8");
const source = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("BrainDrawer settings honesty (L-3)", () => {
  it("has no placeholder settings controls pretending to work", () => {
    expect(source).not.toContain("Setting not connected");
    expect(source).not.toContain("Discussions not connected");
    expect(source).not.toContain("<Switch");
    expect(source).not.toContain('type="checkbox"');
    expect(source).not.toContain("Template Brain");
    expect(source).not.toContain("Release Immutability");
  });

  it("keeps the real, honest settings surfaces", () => {
    expect(source).toContain("setDefaultBranch");
    expect(source).toContain("Local share marker");
    expect(source).toContain("Delete Brain");
    // Not-available rows must explain themselves — honest labelling stays.
    expect(source).toContain("Not available");
    expect(source).toContain("Renaming is not connected yet");
  });
});
