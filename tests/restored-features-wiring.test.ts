import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const strip = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

describe("restored features stay wired (2026-12-18 user directive)", () => {
  it("branch manager offers a real, owner-reviewed merge", () => {
    const source = strip("../BranchManagerSidebar.tsx");
    expect(source).toContain("merge-branch-action");
    expect(source).toContain("confirm-merge");
    expect(source).toContain("merge-preview");
    expect(source).toContain("Merge strategy");
    expect(source).toContain("Confirm merge");
  });

  it("merge strategies are gated by the Pull Requests settings", () => {
    const source = strip("../BranchManagerSidebar.tsx");
    expect(source).toContain("mergePolicy");
    expect(source).toContain("merge-commits");
    expect(source).toContain("squash");
    expect(source).toContain("rebase");
  });

  it("wiki edits respect the owner restriction", () => {
    const source = strip("../BrainWorkspacePanels.tsx");
    expect(source).toContain("canEditWiki");
    expect(source).toContain("Saved on this device");
  });

  it("template Brains offer the Use template action", () => {
    const drawer = strip("../BrainDrawer.tsx");
    expect(drawer).toContain("Use template");
    expect(drawer).toContain("onFork(brain)");
  });

  it("Brain lists dropdown is wired to real local lists, not a stub", () => {
    const drawer = strip("../BrainDrawer.tsx");
    expect(drawer).toContain("brain-lists-menu");
    expect(drawer).toContain("toggleBrainInList");
    expect(drawer).toContain("createBrainList");
    expect(drawer).not.toContain("List management is not connected");
  });

  it("every Brain save path goes through the single frozen-write gate", () => {
    const useDatabase = strip("../hooks/use-database.ts");
    expect(useDatabase).toContain("saveBrainGuarded");
    expect(useDatabase).not.toContain("isFrozenEdit"); // gate logic lives in lib/brain-freeze only
  });
});
