import { describe, expect, it } from "vitest";
import {
  addCircleMemberName,
  creatorMembership,
  removeCircleMemberName,
} from "./circle-membership";

/**
 * Creator bookkeeping for device-only Circles: the header count and the People
 * list must agree, and names are never duplicated or invented.
 */

describe("creator membership", () => {
  it("records the creator as the first member", () => {
    expect(creatorMembership("Isaac Aura")).toEqual({
      memberCount: 1,
      memberNames: ["Isaac Aura"],
    });
  });

  it("keeps the count honest when there is no display name", () => {
    expect(creatorMembership(undefined)).toEqual({ memberCount: 1 });
    expect(creatorMembership("   ")).toEqual({ memberCount: 1 });
    expect(creatorMembership(null)).toEqual({ memberCount: 1 });
  });

  it("trims the stored name", () => {
    expect(creatorMembership("  Joy W.  ").memberNames).toEqual(["Joy W."]);
  });
});

describe("recorded member names", () => {
  it("appends a new name once, case-insensitively", () => {
    expect(addCircleMemberName(["Ada M."], "Isaac")).toEqual(["Ada M.", "Isaac"]);
    expect(addCircleMemberName(["Ada M."], "ada m.")).toEqual(["Ada M."]);
    expect(addCircleMemberName(undefined, "Isaac")).toEqual(["Isaac"]);
    expect(addCircleMemberName(["Ada M."], "   ")).toEqual(["Ada M."]);
  });

  it("removes a name case-insensitively and drops blanks", () => {
    expect(removeCircleMemberName(["Ada M.", "Isaac", ""], "ada m.")).toEqual(["Isaac"]);
    expect(removeCircleMemberName(undefined, "Isaac")).toEqual([]);
  });

  it("never mutates the array it is given", () => {
    const names = ["Ada M."];
    addCircleMemberName(names, "Isaac");
    removeCircleMemberName(names, "Ada M.");
    expect(names).toEqual(["Ada M."]);
  });
});
