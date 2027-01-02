// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { evaluatePost, hasActivePause, liftPauses, moderateCirclePost, saveModeration, type AutoModCheck, type CircleModeration } from "./circle-automod";

const rule = { id: "r1", title: "No adverts", details: "" };
const check = (over: Partial<AutoModCheck>): AutoModCheck => ({
  id: "c", ruleId: "r1", trigger: "link", value: "", action: "block", days: 3, enabled: true, ...over,
});
const config = (...checks: AutoModCheck[]): CircleModeration => ({ rules: [rule], checks });
const NOW = 1_800_000_000_000;
const facts = (text: string, more = {}) => ({ text, now: NOW, history: [], ...more });

describe("evaluatePost", () => {
  it("allows a post nothing matches", () => {
    expect(evaluatePost(config(check({})), facts("Maize storage tips")).outcome).toBe("allow");
  });

  it("names the linked rule when a link is posted", () => {
    const verdict = evaluatePost(config(check({})), facts("buy at www.shop.com"));
    expect(verdict).toMatchObject({ outcome: "block", rule: { title: "No adverts" } });
  });

  it("matches whole words only", () => {
    const words = config(check({ trigger: "words", value: "scam, free money" }));
    expect(evaluatePost(words, facts("This is a SCAM!")).outcome).toBe("block");
    expect(evaluatePost(words, facts("Free, money for you")).outcome).toBe("block");
    expect(evaluatePost(words, facts("I love scampi")).outcome).toBe("allow");
  });

  it("checks account age, hourly rate, repeats and capitals", () => {
    expect(evaluatePost(config(check({ trigger: "new_account", value: "24" })), facts("hi", { accountCreatedAt: NOW - 3_600_000 })).outcome).toBe("block");
    expect(evaluatePost(config(check({ trigger: "new_account", value: "24" })), facts("hi", { accountCreatedAt: NOW - 90_000_000 })).outcome).toBe("allow");
    expect(evaluatePost(config(check({ trigger: "rate", value: "1" })), facts("hi", { history: [{ at: NOW - 1000, text: "a" }] })).outcome).toBe("block");
    expect(evaluatePost(config(check({ trigger: "repeat" })), facts(" Hello ", { history: [{ at: 1, text: "hello" }] })).outcome).toBe("block");
    expect(evaluatePost(config(check({ trigger: "shouting" })), facts("BUY THIS RIGHT NOW PLEASE")).outcome).toBe("block");
  });

  it("applies the strictest check and ignores disabled or unlinked ones", () => {
    const verdict = evaluatePost(config(check({ action: "warn" }), check({ action: "pause", days: 3 })), facts("x.com"));
    expect(verdict.outcome).toBe("pause");
    expect(verdict.pausedUntil).toBe(NOW + 3 * 86_400_000);
    expect(evaluatePost(config(check({ enabled: false }), check({ ruleId: "gone" })), facts("x.com")).outcome).toBe("allow");
  });
});

describe("moderateCirclePost", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the person paused, with the reason, until the time is up", () => {
    saveModeration("circle", config(check({ action: "pause", days: 3 })));
    const post = (text: string, now: number) => moderateCirclePost({ circleId: "circle", userId: "u", text, now });
    expect(post("see x.com", NOW).message).toContain("Rule: No adverts.");
    expect(post("a clean post", NOW + 86_400_000)).toMatchObject({ outcome: "pause" });
    expect(post("a clean post", NOW + 4 * 86_400_000).outcome).toBe("allow");
  });

  it("lets a moderator lift a pause early", () => {
    saveModeration("circle", config(check({ action: "pause", days: 3 })));
    const post = (text: string) => moderateCirclePost({ circleId: "circle", userId: "u", text });
    post("see x.com");
    expect(hasActivePause("circle")).toBe(true);
    liftPauses("circle");
    expect(hasActivePause("circle")).toBe(false);
    expect(post("a clean post").outcome).toBe("allow");
  });
});
