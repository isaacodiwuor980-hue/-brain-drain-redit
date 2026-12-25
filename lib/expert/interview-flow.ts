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
  type TranscriptSnippet,
} from "./draft-session";
import { ingestExpertTranscriptFile, MAX_INTAKE_BYTES } from "./file-intake";
import { parseTranscript, type TranscriptParseError } from "./transcript-parse";
import {
  MAX_CASES,
  MIN_CASES_FOR_CLAIM,
  replayCases,
  type ReplayCase,
  type ReplaySummary,
} from "./replay-validation";

/** Result-style type mirroring DraftResult, with per-line parse errors. */
export type FlowResult<T> =
  | { ok: true; value: T; session: DraftSession }
  | { ok: false; session: DraftSession; errors: string[] };

const okFlow = <T,>(value: T, session: DraftSession): FlowResult<T> => ({
  ok: true,
  value,
  session,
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

function appendParsedSnippets(
  session: DraftSession,
  snippets: TranscriptSnippet[],
  errors: TranscriptParseError[],
): FlowResult<number> {
  const problems: string[] = errors.map((e) => `line ${e.line}: ${e.reason}`);
  const existingIds = new Set(session.transcript.map((item) => item.id));
  let nextIndex = session.transcript.length;
  let working = session;
  let added = 0;
  for (const snippet of snippets) {
    let candidateId = snippet.id;
    while (existingIds.has(candidateId)) {
      nextIndex += 1;
      candidateId = `t${nextIndex}`;
    }
    const uniqueSnippet = candidateId === snippet.id ? snippet : { ...snippet, id: candidateId };
    const r = addSnippet(working, uniqueSnippet);
    if (r.ok) {
      existingIds.add(uniqueSnippet.id);
      working = r.session;
      added += 1;
    } else {
      problems.push(reasonText(r, `snippet ${uniqueSnippet.id}`));
    }
  }
  return added === 0 && problems.length > 0 ? failFlow(working, problems) : okFlow(added, working);
}

/** Parses a pasted transcript block and adds every valid snippet in order. */
export function addTranscriptText(session: DraftSession, raw: string): FlowResult<number> {
  const { snippets, errors } = parseTranscript(raw);
  return appendParsedSnippets(session, snippets, errors);
}

/** Validates and imports a bounded `.txt`/`.md`/`.json` transcript file into the draft. */
export function addTranscriptFile(
  session: DraftSession,
  input: { filename: string; byteLength: number; content: string },
): FlowResult<number> {
  const intake = ingestExpertTranscriptFile(input);
  if (intake.rejectedReason) {
    return failFlow(session, [intake.rejectedReason]);
  }
  return appendParsedSnippets(session, intake.snippets, intake.errors);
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
  MAX_INTAKE_BYTES,
  MIN_CASES_FOR_CLAIM,
  MAX_CASES,
  replayCases,
  type ReplayCase,
  type ReplaySummary,
};
