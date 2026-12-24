import { describe, expect, it } from "vitest";
import { isOwnedCloudBrain, isPublicCloudBrain } from "./cloud-brain-policy";

describe("cloud Brain visibility policy", () => {
  it("requires explicit public visibility", () => {
    expect(isPublicCloudBrain({ isPublic: true })).toBe(true);
    expect(isPublicCloudBrain({ isPublic: false })).toBe(false);
    expect(isPublicCloudBrain({})).toBe(false);
    expect(isPublicCloudBrain({ isPublic: "true" as unknown as boolean })).toBe(false);
  });

  it("matches only a non-empty canonical owner projection", () => {
    const owner = "00000000-0000-4000-8000-000000000001";
    expect(isOwnedCloudBrain({ authorId: owner.toUpperCase() }, owner)).toBe(true);
    expect(isOwnedCloudBrain({ authorId: "another-owner" }, owner)).toBe(false);
    expect(isOwnedCloudBrain({ authorId: owner }, "")).toBe(false);
    expect(isOwnedCloudBrain({}, owner)).toBe(false);
  });
});
