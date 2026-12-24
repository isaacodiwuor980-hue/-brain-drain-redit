import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Brain Connections account isolation", () => {
  it("scopes lists and asynchronous suggestions to the active owner", () => {
    const source = readFileSync(new URL("../BrainDrawer.tsx", import.meta.url), "utf8");
    const start = source.indexOf("function ConnectionsTab(");
    expect(start).toBeGreaterThanOrEqual(0);
    const connections = source.slice(start);

    expect(connections).toContain('idb.getAllStrict<Brain>("brains")');
    expect(connections).toContain("allBrainsState.scopeKey === scopeKey");
    expect(connections).toContain("relatedByTagsState.scopeKey === scopeKey");
    expect(connections).toContain("isOwnedLocalBrain(item, ownerId)");
    expect(connections).toContain("getRelatedBrains(brain.tags, ownerId, brain.id)");
    expect(connections).toContain("activeOwnerRef.current === ownerId");
    expect(connections).toContain("activeOwnerRef.current = ownerId");
    expect(connections).not.toContain('idb.getAll<Brain>("brains")');
    expect(connections).not.toContain("getRelatedBrains(brain.tags, brain.id)");
  });

  it("rechecks the source and target owner before writing a Brain link", () => {
    const source = readFileSync(new URL("../BrainDrawer.tsx", import.meta.url), "utf8");
    const start = source.indexOf("function ConnectionsTab(");
    const connections = source.slice(start);

    expect(connections).toContain('idb.getStrict<Brain>("brains", brain.id)');
    expect(connections).toContain('idb.getStrict<Brain>("brains", linkTarget)');
    expect(connections).toContain("canLinkLocalBrains(current, target, ownerId)");
    expect(connections).toContain("idb.updateOwnedBrain<Brain>(brain.id, ownerId");
    expect(connections).not.toContain('idb.putStrict("brains"');
    expect(connections).not.toContain('idb.put("brains"');
  });
});
