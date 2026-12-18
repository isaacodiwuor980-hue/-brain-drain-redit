import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const raw = readFileSync(new URL("./PostCard.tsx", import.meta.url), "utf8");
// Strip comments so explanatory prose can reference contained APIs without
// tripping the source assertions below (same approach as the smoke harness).
const source = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("PostCard variable-reward vote wiring (LEVER 1)", () => {
  it("dynamically imports confetti only inside the reward roll", () => {
    expect(source).toContain('import("@/lib/confetti")');
    // Never a static import — that would put the canvas module in every card.
    expect(source).not.toContain('from "@/lib/confetti"');
  });

  it("rolls the reward tier and spawns the top-tier bursts", () => {
    expect(source).toContain("rollVoteRewardTier(");
    expect(source).toContain("spawnCelebrationBurst");
    expect(source).toContain("spawnJackpotBurst");
  });

  it("keeps the roll out of contained vote rewards and paused analytics", () => {
    // hooks/use-reputation rejects addXPEvent("vote_bonus", …) and
    // lib/analytics.ts drops "vote_reward" — the reward must stay sensoric.
    expect(source).not.toContain('addXPEvent("vote_bonus"');
    expect(source).not.toContain('trackEvent("vote_reward"');
  });

  it("respects the device capability gate before spawning bursts", () => {
    expect(source).toContain("confettiSuppressed(");
  });
});
