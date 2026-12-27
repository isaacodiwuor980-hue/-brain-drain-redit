import { describe, expect, it } from "vitest";
import type { Brain } from "../lib/types";
import {
  applyReleasedFingerprint,
  brainContentFingerprint,
  FROZEN_MESSAGE,
  isFrozenEdit,
} from "../lib/brain-freeze";

const node = {
  id: "n1",
  node_type: "question" as const,
  question_text: "q",
  result_text: "",
  next_steps: "",
  if_true_node_id: null,
  if_false_node_id: null,
};
const brain = { title: "T", description: "d", category: "c", tags: ["x"] };

describe("Release Immutability freeze enforcement", () => {
  it("fingerprints content stably regardless of field/node order", () => {
    const a = brainContentFingerprint(brain, [node, { ...node, id: "n2" }]);
    const b = brainContentFingerprint(
      { category: "c", tags: ["x"], title: "T", description: "d" },
      [{ ...node, id: "n2" }, node],
    );
    expect(a).toBe(b);
    expect(brainContentFingerprint({ ...brain, title: "T2" }, [node])).not.toBe(a);
  });

  it("blocks content edits while frozen, but always allows the unfreeze save", () => {
    const frozen = {
      releaseImmutability: true,
      releasedFingerprint: brainContentFingerprint(brain, [node]),
    };
    // Same content (flag-only save) is fine.
    expect(isFrozenEdit(frozen, { releaseImmutability: true }, brain, [node])).toBe(false);
    // Content change is blocked.
    expect(
      isFrozenEdit(frozen, { releaseImmutability: true }, { ...brain, title: "New" }, [node]),
    ).toBe(true);
    // Unfreeze is always allowed even alongside content changes.
    expect(
      isFrozenEdit(frozen, { releaseImmutability: false }, { ...brain, title: "New" }, [node]),
    ).toBe(false);
    // Unfrozen brains are never blocked.
    expect(
      isFrozenEdit(
        { releaseImmutability: false },
        { releaseImmutability: true },
        { ...brain, title: "New" },
        [node],
      ),
    ).toBe(false);
  });

  it("captures the fingerprint on freeze and clears it on unfreeze", () => {
    const frozen = applyReleasedFingerprint(
      null,
      { id: "b", created_at: 1, root_node_id: null, ...brain, releaseImmutability: true } as Brain,
      [node],
    );
    expect(frozen.releasedFingerprint).toBe(brainContentFingerprint(brain, [node]));
    const unfrozen = applyReleasedFingerprint(frozen, { ...frozen, releaseImmutability: false }, [
      node,
    ]);
    expect(unfrozen.releasedFingerprint).toBeUndefined();
  });

  it("states the freeze honestly", () => {
    expect(FROZEN_MESSAGE).toContain("on this device");
    expect(FROZEN_MESSAGE).toContain("Release Immutability");
  });
});
