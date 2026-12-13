import { describe, expect, it } from "vitest";
import { isBrainCollaborationAvailable } from "./brain-collaboration-release";

describe("Brain cloud collaboration readiness", () => {
  it("fails closed while either server capability is unavailable", () => {
    expect(isBrainCollaborationAvailable(false, false, false)).toBe(false);
    expect(isBrainCollaborationAvailable(false, true, false)).toBe(false);
    expect(isBrainCollaborationAvailable(true, false, false)).toBe(false);
  });

  it("keeps cloud actions disabled while capability checks are loading", () => {
    expect(isBrainCollaborationAvailable(true, true, true)).toBe(false);
  });

  it("enables cloud actions only when both services are confirmed ready", () => {
    expect(isBrainCollaborationAvailable(true, true, false)).toBe(true);
  });
});
