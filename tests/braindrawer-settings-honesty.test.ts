import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Strip comments so explanatory prose cannot trip the source assertions.
const raw = readFileSync(new URL("../BrainDrawer.tsx", import.meta.url), "utf8");
const source = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("BrainDrawer settings — restored and wired (user directive 2026-12-18)", () => {
  it("restores the removed controls and the editable identity fields", () => {
    expect(source).toContain("Template Brain");
    expect(source).toContain("Release Immutability");
    expect(source).toContain("<Switch");
    expect(source).toContain("brain-name-input"); // Name is editable again
    expect(source).toContain("brain-desc-input"); // Description is editable again
    expect(source).toContain("saveSettings({ title:");
    expect(source).toContain("saveSettings({ description:");
  });

  it("wires every control to the guarded save path (no decorative switches)", () => {
    expect(source).toContain("saveBrainGuarded"); // frozen-gate enforcement
    expect(source).toContain("saveSettings({ isTemplate: checked })");
    expect(source).toContain("saveSettings({ releaseImmutability: true })");
    expect(source).toContain("saveSettings({ releaseImmutability: false })");
    expect(source).toContain("Confirm unfreeze"); // explicit owner action to unfreeze
    expect(source).toContain("wikisEnabled");
    expect(source).toContain("issuesEnabled");
    expect(source).toContain("discussionsEnabled");
    expect(source).toContain("wikisRestrictedToOwner");
    expect(source).toContain("allowMergeCommits");
    expect(source).toContain("allowSquashMerging");
    expect(source).toContain("allowRebaseMerging");
  });

  it("updates only the cloud revision cursor after a confirmed cloud save", () => {
    const start = source.indexOf("const saveOwnerBrainSnapshot");
    const end = source.indexOf("const handleCloudSave", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const cloudSave = source.slice(start, end);

    expect(cloudSave).toContain("idb.updateOwnedBrain<Brain>(brainId, ownerId");
    expect(cloudSave).toContain("current.cloudRevision ?? 0");
    expect(cloudSave).not.toContain("idb.saveBrainWithNodes");
    expect(cloudSave).not.toContain("localNodes");
  });

  it("restores the workspace tabs and the frozen-state banner", () => {
    expect(source).toContain('value="wiki"');
    expect(source).toContain('value="issues"');
    expect(source).toContain('value="discussions"');
    expect(source).toContain("frozen-banner");
  });

  it("keeps honest labelling for things that genuinely cannot work locally", () => {
    expect(source).toContain("Local share marker");
    expect(source).toContain("Not available");
    // Decorative placeholders stay gone — and renaming is now actually connected.
    expect(source).not.toContain("Setting not connected");
    expect(source).not.toContain("Discussions not connected");
    expect(source).not.toContain("Renaming is not connected yet");
    expect(source).not.toContain("These settings are coming soon");
    expect(source).not.toContain("List management is not connected");
  });
});
