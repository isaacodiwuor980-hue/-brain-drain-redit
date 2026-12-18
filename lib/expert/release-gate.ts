/**
 * Source-owned release interlock for the expert-interview pipeline
 * (interview sidebar, interviewer port, replay validation).
 *
 * This constant is deliberately a literal value — never an environment
 * variable, client flag, or database row (AGENTS.md §2). Its state:
 *
 *   false — from the foundation change until the phase-2 gate was met.
 *   true  — since 2026-12-17, by explicit owner instruction in the Arena
 *           session ("let's work on them all", in reply to the option that
 *           named this flip). Gates met at flip time: phase 1 (foundation,
 *           lint/typecheck/tests/build green) and phase 2 (offline pipeline
 *           proof, 20/20 interviews — on synthetic recorded-style fixtures;
 *           real recorded interviews are still outstanding and the plan doc
 *           says so). First and only wired surface: the interview sidebar in
 *           the brain-creation flow (ExpertInterviewSidebar, mounted by
 *           Dashboard). Weighted standing, migrations and any server-side
 *           model remain gated OFF.
 *
 * Changing this value again is still a reviewed source change made by the
 * owner; see docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md.
 */
export const EXPERT_INTERVIEW_RELEASE_APPROVED = true as const;

export function isExpertInterviewAvailable(): boolean {
  return EXPERT_INTERVIEW_RELEASE_APPROVED;
}
