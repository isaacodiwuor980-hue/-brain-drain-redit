import { describe, it, expect } from "vitest";
import { getRoomRole, getRoomVisibility } from "./room-logic";

describe("getRoomRole", () => {
  it("returns the stored role when present (wins over membership)", () => {
    expect(getRoomRole({ role: "steward", joinStatus: "member" })).toBe("steward");
    expect(getRoomRole({ role: "curator" })).toBe("curator");
    expect(getRoomRole({ role: "observer", joinStatus: "member" })).toBe("observer");
    expect(getRoomRole({ role: "contributor" })).toBe("contributor");
  });

  it("defaults a member with no stored role to contributor", () => {
    expect(getRoomRole({ joinStatus: "member" })).toBe("contributor");
  });

  it("returns null for non-members so no badge renders", () => {
    expect(getRoomRole({ joinStatus: "not_member" })).toBeNull();
    expect(getRoomRole({ joinStatus: "pending" })).toBeNull();
    expect(getRoomRole({})).toBeNull();
  });

  it("ignores unknown role strings instead of trusting corrupt values", () => {
    expect(getRoomRole({ role: "admin", joinStatus: "member" })).toBe("contributor");
    expect(getRoomRole({ role: "admin" })).toBeNull();
  });
});

describe("getRoomVisibility", () => {
  // Blueprint §4.1: privacy is canonical and visibility is a projection. Two
  // settings for one decision is how a Circle ends up "public" and "sealed" at
  // the same time.
  it("maps privacy to Room visibility", () => {
    expect(getRoomVisibility({ privacy: "public" })).toBe("open");
    expect(getRoomVisibility({ privacy: "restricted" })).toBe("gated");
    expect(getRoomVisibility({ privacy: "private" })).toBe("sealed");
  });

  it("never lets a stale stored visibility contradict privacy", () => {
    expect(getRoomVisibility({ visibility: "sealed", privacy: "public" })).toBe("open");
    expect(getRoomVisibility({ visibility: "open", privacy: "restricted" })).toBe("gated");
    expect(getRoomVisibility({ visibility: "gated", privacy: "private" })).toBe("sealed");
  });

  it("still reads a stored visibility when no privacy value exists", () => {
    expect(getRoomVisibility({ visibility: "gated" })).toBe("gated");
    expect(getRoomVisibility({ visibility: "sealed" })).toBe("sealed");
    expect(getRoomVisibility({ visibility: "open" })).toBe("open");
    expect(getRoomVisibility({ visibility: "nonsense" })).toBe("open");
  });

  it("defaults to open when neither is set", () => {
    expect(getRoomVisibility({})).toBe("open");
    expect(getRoomVisibility({ privacy: undefined, visibility: undefined })).toBe("open");
  });

  it("keeps privacy and visibility projections in step for every privacy value", () => {
    const pairs: Array<[string, string]> = [
      ["public", "open"],
      ["restricted", "gated"],
      ["private", "sealed"],
    ];
    for (const [privacy, expected] of pairs) {
      // The projected label is the only thing any surface may render.
      expect(getRoomVisibility({ privacy })).toBe(expected);
      // A record that stores the projection back still agrees with itself.
      expect(getRoomVisibility({ privacy, visibility: expected })).toBe(expected);
    }
  });
});
