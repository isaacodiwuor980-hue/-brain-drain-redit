/**
 * Source-owned release interlock for the experimental expert-interview
 * pipeline (live-draft sidebar, interviewer port, replay validation).
 *
 * This constant is deliberately a literal `false`. Per AGENTS.md §2, an
 * environment variable, client flag, database row or passing test cannot
 * authorize a live feature; changing this value is a reviewed source change
 * made by the owner after the gates in
 * docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md are met.
 *
 * Nothing in the application imports lib/expert yet (enforced by
 * lib/expert/boundary.test.ts), so the pure modules here cannot affect
 * runtime behaviour until the owner wires them in.
 */
export const EXPERT_INTERVIEW_RELEASE_APPROVED = false as const;

export function isExpertInterviewAvailable(): boolean {
  return EXPERT_INTERVIEW_RELEASE_APPROVED;
}
