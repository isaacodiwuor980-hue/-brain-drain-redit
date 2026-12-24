/**
 * Rule-based draft suggestions — the model-free stand-in for the phase-4
 * interviewer model. Deterministic, evidence-perfect, and deliberately
 * conservative: it never invents wording, it re-proposes the expert's own
 * sentences as editable ghost nodes.
 *
 * Rules (no NLP tricks, easy to audit):
 *  - Only EXPERT snippets are proposed. Interviewer speech is a question the
 *    expert was asked, not knowledge the expert gave; source documents are
 *    cited via their own snippet when the expert confirms a node against it.
 *  - A snippet already cited by any node — including its own pending
 *    proposals — is never re-proposed, so pressing "draft" twice never
 *    duplicates a ghost.
 *  - A sentence ending in "?" becomes a QUESTION proposal with its own text.
 *    Everything else becomes an OUTCOME proposal (result_text = the
 *    sentence). The expert flips type and edits wording before confirming —
 *    confirming is a decision, not a rubber stamp.
 *  - Proposal ids are derived from snippet ids (`sug-<snippetId>`) so re-running
 *    the suggester revises its own pending proposals instead of piling up
 *    duplicates.
 */
import { proposeNode, type DraftSession, type NodeInput } from "./draft-session";

const MAX_SUGGEST_TEXT = 300;

export interface SuggestionResult {
  session: DraftSession;
  /** Node ids of the pending proposals created/revised by this run. */
  proposed: string[];
  /** Snippet ids skipped because they are already cited by a node. */
  alreadyCited: string[];
}

const clip = (text: string): string =>
  text.length <= MAX_SUGGEST_TEXT ? text : `${text.slice(0, MAX_SUGGEST_TEXT - 1)}…`;

export function suggestFromTranscript(session: DraftSession, now: number): SuggestionResult {
  const cited = new Set<string>();
  for (const node of Object.values(session.nodes)) {
    for (const e of node.evidenceSnippetIds) cited.add(e);
  }
  const proposed: string[] = [];
  const alreadyCited: string[] = [];
  let working = session;

  for (const snippet of session.transcript) {
    if (snippet.speaker !== "expert") continue;
    if (cited.has(snippet.id)) {
      alreadyCited.push(snippet.id);
      continue;
    }
    const isQuestion = snippet.text.trim().endsWith("?");
    const input: NodeInput = isQuestion
      ? { id: `sug-${snippet.id}`, node_type: "question", question_text: clip(snippet.text) }
      : { id: `sug-${snippet.id}`, node_type: "outcome", result_text: clip(snippet.text) };
    const r = proposeNode(working, input, [snippet.id], now);
    if (r.ok === true) {
      working = r.session;
      proposed.push(input.id);
    }
    // A rejected proposal here can only be a session-level cap (too many
    // nodes/snippets) — stop quietly rather than half-suggesting.
    else if (r.reason === "too_many_nodes" || r.reason === "too_many_snippets") {
      break;
    }
    // expert_locked / resolved_locked cannot happen: cited snippets were
    // skipped, so `sug-<id>` either does not exist or is still pending.
  }
  return { session: working, proposed, alreadyCited };
}
