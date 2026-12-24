import { describe, expect, it } from "vitest";
import { evaluateAdminAssistRules, type AdminAssistRuleConfig } from "./circle-admin-assist";

const baseRules: AdminAssistRuleConfig[] = [
  {
    id: "rule-age",
    ruleName: "New account check",
    ruleKind: "account_age_days",
    actionMode: "review_only",
    enabled: true,
    version: 1,
    threshold: { minDays: 7 },
  },
  {
    id: "rule-links",
    ruleName: "Link cap",
    ruleKind: "max_links",
    actionMode: "hold_queue",
    enabled: true,
    version: 2,
    threshold: { maxLinks: 1 },
  },
  {
    id: "rule-keyword",
    ruleName: "Blocked promo phrase",
    ruleKind: "blocked_keyword",
    actionMode: "hold_queue",
    enabled: true,
    version: 1,
    threshold: { keywords: ["guaranteed profit"] },
  },
  {
    id: "rule-disabled",
    ruleName: "Disabled velocity rule",
    ruleKind: "velocity_limit",
    actionMode: "hold_queue",
    enabled: false,
    version: 1,
    threshold: { maxRecentActions: 1 },
  },
];

describe("evaluateAdminAssistRules", () => {
  it("allows benign posts from established complete accounts and ignores disabled rules", () => {
    const result = evaluateAdminAssistRules(baseRules, {
      content: "Reading summary with one reference https://example.org/paper",
      accountAgeDays: 45,
      profileComplete: true,
      recentActionsInWindow: 10,
    });
    expect(result).toEqual({ outcome: "allow", matches: [] });
  });

  it("flags review_only rules without escalating to hold_queue", () => {
    const result = evaluateAdminAssistRules(baseRules, {
      content: "Hello Circle!",
      accountAgeDays: 2,
      profileComplete: true,
      recentActionsInWindow: 1,
    });
    expect(result.outcome).toBe("review_only");
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({
      ruleId: "rule-age",
      actionMode: "review_only",
      policyVersion: 1,
    });
  });

  it("elevates to hold_queue with explainable reasons and never emits auto-ban", () => {
    const result = evaluateAdminAssistRules(baseRules, {
      content: "Guaranteed profit at https://a.test and https://b.test",
      accountAgeDays: 1,
      profileComplete: false,
      recentActionsInWindow: 1,
    });
    expect(result.outcome).toBe("hold_queue");
    expect(result.matches.map((match) => match.ruleId)).toEqual(["rule-age", "rule-links", "rule-keyword"]);
    for (const match of result.matches) {
      expect(["review_only", "hold_queue"]).toContain(match.actionMode);
      expect(match.reason.length).toBeGreaterThan(10);
    }
  });
});
