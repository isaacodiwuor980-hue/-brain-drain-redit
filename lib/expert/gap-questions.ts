/**
 * Deterministic "what did you forget?" questions built from the existing
 * brain validator. No model is involved: every question is a template filled
 * with text the expert already wrote.
 */
import type { Brain, Node } from "../types";
import { validateBrain, type BrainIssue } from "../brain-validator";

export interface GapQuestion {
  code: BrainIssue["code"];
  level: BrainIssue["level"];
  nodeId?: string;
  question: string;
}

const clip = (s: string | undefined, n = 120) => {
  const t = (s ?? "").trim().replace(/\s+/g, " ");
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function gapQuestionsFor(brain: Brain, nodes: Node[]): GapQuestion[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return validateBrain(brain, nodes).map((issue) => {
    const node = issue.nodeId ? byId.get(issue.nodeId) : undefined;
    const label =
      node?.node_type === "outcome" ? clip(node.result_text) : clip(node?.question_text);
    const quoted = label ? `"${label}"` : "this step";
    let question: string;
    switch (issue.code) {
      case "no-root":
        question = "Which question do you ask first when you start on this problem?";
        break;
      case "no-questions":
        question = "What is the first thing you check or ask when this situation comes up?";
        break;
      case "no-outcomes":
        question = "What final recommendation or result should this brain give?";
        break;
      case "missing-question-text":
        question = "One question has no wording yet. What exactly do you ask there?";
        break;
      case "missing-result-text":
        question = `The outcome ${quoted} has no result text. What should the person conclude?`;
        break;
      case "missing-branch":
        question = `For ${quoted}: what happens if the answer is YES, and what if it is NO?`;
        break;
      case "dead-end":
        question = `A branch of ${quoted} points to a step that was removed. What should happen next there?`;
        break;
      case "unreachable":
        question = `${quoted} can never be reached. Which question should lead to it?`;
        break;
      case "self-reference":
        question = `${quoted} points back to itself. Where should it lead instead?`;
        break;
      case "cycle":
        question = `${quoted} is part of a loop. Which answer should break out of the loop and lead to an outcome?`;
        break;
    }
    return { code: issue.code, level: issue.level, nodeId: issue.nodeId, question };
  });
}
