/**
 * Pure actions behind the expert-interview sidebar. The React component stays
 * thin; every state change goes through these helpers so the whole interview
 * flow is unit-testable without a DOM (and shares one draft + one validator
 * with the manual path, per the plan).
 */
import { validateBrain } from "../brain-validator";
import type { BrainData } from "../types";
import { buildBrainFromDraft, type BrainMeta } from "./draft-to-brain";
import {
  addSnippet,
  confirmNode,
  createDraftSession,
  expertUpsertNode,
  rejectNode,
  setRoot,
  undo,
  redo,
  type DraftResult,
  type DraftSession,
  type NodeInput,
} from "./draft-session";
import { parseTranscript } from "./transcript-parse";

/** Result-style type mirroring DraftResult, with per-line parse problems. */
export type FlowResult<T> =
  | { ok: true; value: T; session: DraftSession; problems: string[] }
  | { ok: false; session: DraftSession; errors: string[] };

const okFlow = <T,>(value: T, session: DraftSession, problems: string[] = []): FlowResult<T> => ({
  ok: true,
  value,
  session,
  problems,
});
const failFlow = <T,>(session: DraftSession, errors: string[]): FlowResult<T> => ({
  ok: false,
  session,
  errors,
});

const reasonText = (r: DraftResult, what: string): string =>
  // `=== false` narrows where truthiness does not (no strictNullChecks here).
  r.ok === false ? `${what}: ${String(r.reason)}` : "";

export function createSidebarSession(ownerId: string): DraftSession {
  // The real brain id is minted at save time (like the wizard); the draft
  // only needs a stable id for its own bookkeeping.
  return createDraftSession("draft", ownerId.trim() || "local-device");
}

/** Parses a pasted transcript block and adds every valid snippet in order. */
export function addTranscriptText(
  session: DraftSession,
  raw: string,
  now: number = Date.now(),
): FlowResult<number> {
  const { snippets, errors } = parseTranscript(raw);
  const problems: string[] = errors.map((e) => `line ${e.line}: ${e.reason}`);
  let working = session;
  let added = 0;
  let tick = 0;
  for (const snippet of snippets) {
    const r = addSnippet(working, snippet, now + tick);
    tick += 1;
    if (r.ok) {
      working = r.session;
      added += 1;
    } else {
      problems.push(reasonText(r, `snippet ${snippet.id}`));
    }
  }
  // Partial success still succeeds, but the caller must see WHICH lines were
  // skipped — silent partial imports would hide evidence the expert believed
  // was captured.
  return added === 0 && problems.length > 0 ? failFlow(working, problems) : okFlow(added, working, problems);
}

/** One expert edit/confirm/reject over a ghost proposal. */
export type GhostAction =
  | { kind: "confirm"; nodeId: string }
  | { kind: "reject"; nodeId: string }
  | { kind: "edit"; input: NodeInput };

export function resolveGhost(session: DraftSession, action: GhostAction, now: number): FlowResult<string> {
  const r =
    action.kind === "confirm"
      ? confirmNode(session, action.nodeId, now)
      : action.kind === "reject"
        ? rejectNode(session, action.nodeId, now)
        : expertUpsertNode(session, action.input, now);
  return r.ok
    ? okFlow(action.kind === "edit" ? action.input.id : action.nodeId, r.session)
    : failFlow(r.session, [reasonText(r, action.kind)]);
}

export interface SaveInput {
  title: string;
  category: string;
  description: string;
}

export type SaveAttempt =
  | { ok: true; data: BrainData; issues: string[] }
  | { ok: false; blockers: string[] };

/**
 * Builds the final BrainData from the confirmed draft. Refuses to save an
 * unfinished interview: pending ghosts must be resolved first, and the
 * existing validator must report zero errors (warnings are surfaced but do
 * not block — the wizard has the same policy).
 */
export function saveDraft(
  session: DraftSession,
  input: SaveInput,
  brainId: string,
): SaveAttempt {
  const title = input.title.trim();
  if (title.length === 0) {
    return { ok: false, blockers: ["Give the brain a title first."] };
  }
  const meta: BrainMeta = {
    id: brainId,
    title,
    category: input.category.trim(),
    description: input.description.trim(),
    created_at: Date.now(),
  };
  const build = buildBrainFromDraft(session, meta);
  const blockers: string[] = [];
  if (build.pendingCount > 0) {
    blockers.push(
      `${build.pendingCount} proposal${build.pendingCount === 1 ? "" : "s"} still waiting for you — confirm or reject the ghost nodes first.`,
    );
  }
  const errorIssues = build.issues.filter((i) => i.level === "error");
  if (errorIssues.length > 0) {
    for (const issue of errorIssues.slice(0, 5)) blockers.push(issue.message);
  }
  if (blockers.length > 0) return { ok: false, blockers };
  return {
    ok: true,
    data: { brain: build.brain, nodes: build.nodes },
    issues: build.issues.filter((i) => i.level === "warning").map((i) => i.message),
  };
}

/** Pure passthroughs so the component imports one module for all flow actions. */
export {
  confirmNode,
  expertUpsertNode,
  rejectNode,
  setRoot,
  undo,
  redo,
  validateBrain,
};
