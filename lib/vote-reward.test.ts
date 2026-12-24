import { describe, expect, it, vi } from "vitest";
import { rollVoteRewardTier } from "./vote-reward";

describe("rollVoteRewardTier", () => {
  it("maps rolls to tiers at the 80/15/4/1 boundaries", () => {
    expect(rollVoteRewardTier(() => 0)).toBe("light");
    expect(rollVoteRewardTier(() => 0.7999)).toBe("light");
    expect(rollVoteRewardTier(() => 0.8)).toBe("success");
    expect(rollVoteRewardTier(() => 0.9499)).toBe("success");
    expect(rollVoteRewardTier(() => 0.95)).toBe("celebration");
    expect(rollVoteRewardTier(() => 0.9899)).toBe("celebration");
    expect(rollVoteRewardTier(() => 0.99)).toBe("jackpot");
    expect(rollVoteRewardTier(() => 0.9999)).toBe("jackpot");
  });

  it("defaults to Math.random when no generator is provided", () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.97);
    try {
      expect(rollVoteRewardTier()).toBe("celebration");
    } finally {
      spy.mockRestore();
    }
  });
});
