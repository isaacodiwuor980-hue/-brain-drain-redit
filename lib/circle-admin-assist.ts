export type AdminAssistRuleKind =
  | "account_age_days"
  | "max_links"
  | "blocked_keyword"
  | "velocity_limit"
  | "profile_incomplete"
  | "manual_keyword_alert";

export type AdminAssistActionMode = "review_only" | "hold_queue";

export interface AdminAssistRuleConfig {
  id: string;
  ruleName: string;
  ruleKind: AdminAssistRuleKind;
  actionMode: AdminAssistActionMode;
  enabled: boolean;
  version: number;
  threshold: {
    minDays?: number;
    maxLinks?: number;
    keywords?: string[];
    maxRecentActions?: number;
  };
}

export interface AdminAssistCandidateContext {
  content: string;
  accountAgeDays: number;
  profileComplete: boolean;
  recentActionsInWindow: number;
}

export interface AdminAssistMatch {
  ruleId: string;
  ruleName: string;
  ruleKind: AdminAssistRuleKind;
  actionMode: AdminAssistActionMode;
  reason: string;
  policyVersion: number;
}

export interface AdminAssistEvaluationResult {
  outcome: "allow" | "review_only" | "hold_queue";
  matches: AdminAssistMatch[];
}

function countHttpUrls(text: string): number {
  const matches = text.match(/https?:\/\/\S+/gi);
  return matches ? matches.length : 0;
}

/**
 * Pure, explainable Admin Assist evaluator.
 *
 * Non-negotiable invariant (CIRCLE_ADMIN_PLATFORM_EXECUTION_PLAN.md Phase 3):
 * rules are configurable and may only emit `review_only` alerts or `hold_queue`
 * holds. They NEVER auto-ban, auto-suspend, or apply irreversible sanctions.
 */
export function evaluateAdminAssistRules(
  rules: readonly AdminAssistRuleConfig[],
  candidate: AdminAssistCandidateContext,
): AdminAssistEvaluationResult {
  const matches: AdminAssistMatch[] = [];
  const lowerContent = candidate.content.toLowerCase();

  for (const rule of rules) {
    if (!rule.enabled) continue;

    switch (rule.ruleKind) {
      case "account_age_days": {
        const minDays = rule.threshold.minDays ?? 7;
        if (candidate.accountAgeDays < minDays) {
          matches.push({
            ruleId: rule.id,
            ruleName: rule.ruleName,
            ruleKind: rule.ruleKind,
            actionMode: rule.actionMode,
            reason: `Account age (${candidate.accountAgeDays}d) is under configured threshold (${minDays}d).`,
            policyVersion: rule.version,
          });
        }
        break;
      }
      case "max_links": {
        const maxLinks = rule.threshold.maxLinks ?? 2;
        const found = countHttpUrls(candidate.content);
        if (found > maxLinks) {
          matches.push({
            ruleId: rule.id,
            ruleName: rule.ruleName,
            ruleKind: rule.ruleKind,
            actionMode: rule.actionMode,
            reason: `Submission contains ${found} links (threshold: ${maxLinks}).`,
            policyVersion: rule.version,
          });
        }
        break;
      }
      case "blocked_keyword":
      case "manual_keyword_alert": {
        const keywords = (rule.threshold.keywords ?? [])
          .map((keyword) => keyword.trim().toLowerCase())
          .filter((keyword) => keyword.length >= 2);
        const hit = keywords.find((keyword) => lowerContent.includes(keyword));
        if (hit) {
          matches.push({
            ruleId: rule.id,
            ruleName: rule.ruleName,
            ruleKind: rule.ruleKind,
            actionMode: rule.actionMode,
            reason: `Matched configured keyword "${hit}" for moderator review.`,
            policyVersion: rule.version,
          });
        }
        break;
      }
      case "velocity_limit": {
        const maxActions = rule.threshold.maxRecentActions ?? 5;
        if (candidate.recentActionsInWindow > maxActions) {
          matches.push({
            ruleId: rule.id,
            ruleName: rule.ruleName,
            ruleKind: rule.ruleKind,
            actionMode: rule.actionMode,
            reason: `Recent activity (${candidate.recentActionsInWindow}) exceeded threshold (${maxActions}).`,
            policyVersion: rule.version,
          });
        }
        break;
      }
      case "profile_incomplete": {
        if (!candidate.profileComplete) {
          matches.push({
            ruleId: rule.id,
            ruleName: rule.ruleName,
            ruleKind: rule.ruleKind,
            actionMode: rule.actionMode,
            reason: "Author profile is incomplete; queued for human verification.",
            policyVersion: rule.version,
          });
        }
        break;
      }
    }
  }

  const outcome = matches.some((match) => match.actionMode === "hold_queue")
    ? "hold_queue"
    : matches.length > 0
      ? "review_only"
      : "allow";

  return { outcome, matches };
}
