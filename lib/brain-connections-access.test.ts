import { describe, expect, it } from "vitest";
import { canLinkLocalBrains, isOwnedLocalBrain } from "./brain-connections-access";
import type { Brain } from "./types";

function brain(id: string, localOwnerId?: string, extra: Record<string, unknown> = {}): Brain & { __cloudMetadataOnly?: boolean } {
  return {
    id,
    localOwnerId,
    title: id,
    category: "",
    description: "",
    created_at: 1,
    root_node_id: null,
    ...extra,
  };
}

describe("local Brain connection ownership", () => {
  it("recognizes only records explicitly owned by the active account", () => {
    expect(isOwnedLocalBrain(brain("alice-brain", "alice"), "alice")).toBe(true);
    expect(isOwnedLocalBrain(brain("bob-brain", "bob"), "alice")).toBe(false);
    expect(isOwnedLocalBrain(brain("legacy-brain"), "alice")).toBe(false);
    expect(isOwnedLocalBrain(brain("no-owner-brain", "alice"), null)).toBe(false);
  });

  it("does not treat cloud metadata-only rows as locally owned Brains", () => {
    expect(isOwnedLocalBrain(
      brain("cloud-stub", "alice", { __cloudMetadataOnly: true }),
      "alice",
    )).toBe(false);
  });

  it("allows links only between two distinct Brains owned by the same active account", () => {
    const aliceSource = brain("alice-source", "alice");
    const aliceTarget = brain("alice-target", "alice");
    expect(canLinkLocalBrains(aliceSource, aliceTarget, "alice")).toBe(true);
    expect(canLinkLocalBrains(aliceSource, brain("bob-target", "bob"), "alice")).toBe(false);
    expect(canLinkLocalBrains(brain("bob-source", "bob"), aliceTarget, "alice")).toBe(false);
    expect(canLinkLocalBrains(aliceSource, brain("alice-source", "alice"), "alice")).toBe(false);
    expect(canLinkLocalBrains(aliceSource, aliceTarget, null)).toBe(false);
  });
});
