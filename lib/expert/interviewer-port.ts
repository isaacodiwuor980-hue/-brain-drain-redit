/**
 * Swappable interviewer boundary. The app depends only on this interface, so
 * the model behind it (a self-hosted open-weight model, a rule-based stub, or
 * anything else) can change without touching the sidebar or the draft logic.
 *
 * Adapters that call a model MUST run server-side so keys and conversation
 * text never reach the browser, and must follow the data policy in the plan
 * (consent before sending text, no training without explicit opt-in).
 * This file ships only the interface and a model-free stub.
 */
import type { GapQuestion } from "./gap-questions";
import type { TranscriptSnippet } from "./draft-session";

export type InterviewerTurn = { kind: "ask"; question: string } | { kind: "done" };

export interface InterviewerInput {
  transcript: readonly TranscriptSnippet[];
  gaps: readonly GapQuestion[];
}

export interface InterviewerPort {
  readonly id: string;
  nextTurn(input: InterviewerInput): Promise<InterviewerTurn>;
}

/**
 * Canonical gap ordering: errors before warnings, stable within a level.
 * The stub asks in this order, and anything that predicts what the stub
 * will ask (e.g. the pipeline proof) MUST use this helper rather than
 * re-deriving its own sort — a drift would silently break that prediction.
 */
export function orderedGaps(gaps: readonly GapQuestion[]): GapQuestion[] {
  return [...gaps].sort((a, b) => (a.level === b.level ? 0 : a.level === "error" ? -1 : 1));
}

/** Model-free stub: asks the validator's gap questions in order, errors first. */
export const stubInterviewer: InterviewerPort = {
  id: "stub-gap-questions",
  async nextTurn({ gaps }) {
    const first = orderedGaps(gaps)[0];
    return first ? { kind: "ask", question: first.question } : { kind: "done" };
  },
};
