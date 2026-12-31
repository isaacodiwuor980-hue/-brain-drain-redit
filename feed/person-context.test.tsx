// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { mutualsSentence } from "./PersonContext";

describe("mutualsSentence", () => {
  it("describes the relationship and names shared followers", () => {
    expect(mutualsSentence({ mutual: true, followsYou: true, count: 5, people: [{ displayName: "Ann" }, { displayName: "Ben" }] }))
      .toEqual(["You follow each other.", "Followed by Ann, Ben and 3 more you follow."]);
  });
  it("says nothing when there is no connection", () => {
    expect(mutualsSentence({ mutual: false, followsYou: false, count: 0, people: [] })).toEqual([]);
  });
});
