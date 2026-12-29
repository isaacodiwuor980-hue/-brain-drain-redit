import { describe, expect, it } from "vitest";
import { CIRCLE_RELEASE_GATES } from "./circle-release-gates";

describe("Circle platform source-owned release interlocks", () => {
  it("keeps every extended Circle sub-surface frozen false", () => {
    expect(Object.isFrozen(CIRCLE_RELEASE_GATES)).toBe(true);
    expect(CIRCLE_RELEASE_GATES).toEqual({
      invitations: false,
      events: false,
      moderationQueue: false,
      communityContent: false,
      chatSearchBadges: false,
      polls: false,
      subCircles: false,
    });
  });
});
