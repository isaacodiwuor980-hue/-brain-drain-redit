/**
 * Live-draft session for the expert-interview sidebar (pure, no I/O).
 *
 * Design rules (see docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md):
 *  - The expert is the author. An AI/interviewer may only PROPOSE nodes, and
 *    every proposal must cite transcript evidence spoken by the expert or
 *    taken from a source file — never evidence the interviewer wrote itself.
 *  - Proposals stay "pending" ghost nodes until the expert confirms them.
 *  - A node the expert has edited, confirmed or rejected can never be
 *    overwritten by an AI proposal.
 *  - Every change is undoable and recorded in an audit log.
 *
 * Provenance lives in this sidecar, not on the persisted `Node`, so the
 * existing Brain schema, IndexedDB stores and API validation are untouched.
 */

export const MAX_NODES = 1000;
export const MAX_SNIPPETS = 2000;
export const MAX_TEXT = 2000;
export const MAX_HISTORY = 100;
export const MAX_LOG = 1000;

export type Speaker = "expert" | "interviewer" | "source";
export type DraftOrigin = "expert" | "ai_draft";
export type DraftStatus = "pending" | "confirmed" | "rejected";

export interface TranscriptSnippet {
  id: string;
  speaker: Speaker;
  text: string;
  sourceRef?: { kind: "file" | "url"; id: string; label?: string; page?: number };
}

/** Marks knowledge the expert could not fully put into words. */
export interface JudgmentNote {
  /** false = "I just know" — kept honestly as judgment-based. */
  explained: boolean;
  exampleCaseIds: string[];
}

export interface NodeInput {
  id: string;
  node_type: "question" | "outcome";
  question_text?: string;
  if_true_node_id?: string | null;
  if_false_node_id?: string | null;
  result_text?: string;
  next_steps?: string;
  judgment?: JudgmentNote;
}

export interface DraftNode extends NodeInput {
  origin: DraftOrigin;
  status: DraftStatus;
  /** True once the expert has edited the node's content. */
  expertTouched: boolean;
  evidenceSnippetIds: string[];
}

export interface DraftLogEntry {
  at: number;
  actor: "expert" | "ai";
  action: string;
  nodeId?: string;
}

interface Snapshot {
  nodes: Record<string, DraftNode>;
  order: string[];
  rootNodeId: string | null;
  transcript: TranscriptSnippet[];
}

export interface DraftSession extends Snapshot {
  brainId: string;
  /** Local device owner supplied by the app layer; never trusted as authority. */
  ownerId: string;
  transcript: TranscriptSnippet[];
  log: DraftLogEntry[];
  undoStack: Snapshot[];
  redoStack: Snapshot[];
}

export type DraftRejection =
  | "empty_text"
  | "too_long"
  | "duplicate_snippet"
  | "too_many_snippets"
  | "too_many_nodes"
  | "invalid_node"
  | "missing_evidence"
  | "unknown_evidence"
  | "evidence_not_from_expert_or_source"
  | "expert_locked"
  | "resolved_locked"
  | "not_found"
  | "nothing_to_undo"
  | "nothing_to_redo";

export type DraftResult =
  | { ok: true; session: DraftSession }
  | { ok: false; reason: DraftRejection; session: DraftSession };

const ok = (session: DraftSession): DraftResult => ({ ok: true, session });
const fail = (session: DraftSession, reason: DraftRejection): DraftResult => ({
  ok: false,
  reason,
  session,
});

export function createDraftSession(brainId: string, ownerId: string): DraftSession {
  return {
    brainId,
    ownerId,
    transcript: [],
    nodes: {},
    order: [],
    rootNodeId: null,
    log: [],
    undoStack: [],
    redoStack: [],
  };
}

const snapshot = (s: DraftSession): Snapshot => ({
  nodes: s.nodes,
  order: s.order,
  rootNodeId: s.rootNodeId,
  transcript: s.transcript,
});

function commit(
  s: DraftSession,
  next: Snapshot,
  entry: Omit<DraftLogEntry, "at">,
  now: number,
): DraftSession {
  return {
    ...s,
    ...next,
    undoStack: [...s.undoStack, snapshot(s)].slice(-MAX_HISTORY),
    redoStack: [],
    log: [...s.log, { at: now, ...entry }].slice(-MAX_LOG),
  };
}

const validId = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= 120;

function textProblem(value: unknown): DraftRejection | null {
  if (value === undefined) return null;
  if (typeof value !== "string") return "invalid_node";
  return value.length > MAX_TEXT ? "too_long" : null;
}

function validateInput(input: NodeInput): DraftRejection | null {
  if (!input || !validId(input.id)) return "invalid_node";
  if (input.node_type !== "question" && input.node_type !== "outcome") return "invalid_node";
  for (const v of [input.question_text, input.result_text, input.next_steps]) {
    const problem = textProblem(v);
    if (problem) return problem;
  }
  for (const link of [input.if_true_node_id, input.if_false_node_id]) {
    if (link !== undefined && link !== null && !validId(link)) return "invalid_node";
  }
  return null;
}

export function addSnippet(s: DraftSession, snippet: TranscriptSnippet, now: number): DraftResult {
  if (!snippet || !validId(snippet.id)) return fail(s, "invalid_node");
  if (typeof snippet.text !== "string" || snippet.text.trim().length === 0) {
    return fail(s, "empty_text");
  }
  if (snippet.text.length > MAX_TEXT * 2) return fail(s, "too_long");
  if (s.transcript.some((t) => t.id === snippet.id)) return fail(s, "duplicate_snippet");
  if (s.transcript.length >= MAX_SNIPPETS) return fail(s, "too_many_snippets");
  // Transcript additions are undoable and logged like every other change
  // (plan invariant 4): the transcript is the evidence base, so editing it
  // must be traceable too.
  return ok(
    commit(
      s,
      { nodes: s.nodes, order: s.order, rootNodeId: s.rootNodeId, transcript: [...s.transcript, snippet] },
      { actor: "expert", action: "add_snippet", nodeId: snippet.id },
      now,
    ),
  );
}

/**
 * AI/interviewer proposal. Rejected unless it cites evidence that exists in
 * the transcript and that was spoken by the expert or taken from a source.
 */
export function proposeNode(
  s: DraftSession,
  input: NodeInput,
  evidenceSnippetIds: string[],
  now: number,
): DraftResult {
  const invalid = validateInput(input);
  if (invalid) return fail(s, invalid);
  if (!Array.isArray(evidenceSnippetIds) || evidenceSnippetIds.length === 0) {
    return fail(s, "missing_evidence");
  }
  const cited = evidenceSnippetIds.map((id) => s.transcript.find((t) => t.id === id));
  if (cited.some((c) => !c)) return fail(s, "unknown_evidence");
  if (!cited.some((c) => c!.speaker === "expert" || c!.speaker === "source")) {
    return fail(s, "evidence_not_from_expert_or_source");
  }
  const existing = s.nodes[input.id];
  if (existing) {
    if (existing.expertTouched) return fail(s, "expert_locked");
    if (existing.status !== "pending") return fail(s, "resolved_locked");
  } else if (s.order.length >= MAX_NODES) {
    return fail(s, "too_many_nodes");
  }
  const node: DraftNode = {
    ...input,
    origin: "ai_draft",
    status: "pending",
    expertTouched: false,
    evidenceSnippetIds: [...evidenceSnippetIds],
  };
  return ok(
    commit(
      s,
      {
        nodes: { ...s.nodes, [node.id]: node },
        order: existing ? s.order : [...s.order, node.id],
        rootNodeId: s.rootNodeId,
        transcript: s.transcript,
      },
      { actor: "ai", action: existing ? "revise_proposal" : "propose_node", nodeId: node.id },
      now,
    ),
  );
}

/** Expert authors or edits a node directly. Always confirmed and locked from AI overwrite. */
export function expertUpsertNode(s: DraftSession, input: NodeInput, now: number): DraftResult {
  const invalid = validateInput(input);
  if (invalid) return fail(s, invalid);
  const existing = s.nodes[input.id];
  if (!existing && s.order.length >= MAX_NODES) return fail(s, "too_many_nodes");
  const merged: DraftNode = {
    ...(existing ?? { evidenceSnippetIds: [] }),
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
    id: input.id,
    node_type: input.node_type,
    origin: existing?.origin ?? "expert",
    status: "confirmed",
    expertTouched: true,
  } as DraftNode;
  return ok(
    commit(
      s,
      {
        nodes: { ...s.nodes, [merged.id]: merged },
        order: existing ? s.order : [...s.order, merged.id],
        rootNodeId: s.rootNodeId,
        transcript: s.transcript,
      },
      { actor: "expert", action: existing ? "edit_node" : "add_node", nodeId: merged.id },
      now,
    ),
  );
}

export function confirmNode(s: DraftSession, nodeId: string, now: number): DraftResult {
  const node = s.nodes[nodeId];
  if (!node) return fail(s, "not_found");
  if (node.status !== "pending") return fail(s, "resolved_locked");
  return ok(
    commit(
      s,
      {
        nodes: { ...s.nodes, [nodeId]: { ...node, status: "confirmed" } },
        order: s.order,
        rootNodeId: s.rootNodeId,
        transcript: s.transcript,
      },
      { actor: "expert", action: "confirm_node", nodeId },
      now,
    ),
  );
}

export function rejectNode(s: DraftSession, nodeId: string, now: number): DraftResult {
  const node = s.nodes[nodeId];
  if (!node) return fail(s, "not_found");
  if (node.status === "rejected") return fail(s, "resolved_locked");
  return ok(
    commit(
      s,
      {
        nodes: { ...s.nodes, [nodeId]: { ...node, status: "rejected", expertTouched: true } },
        order: s.order,
        rootNodeId: s.rootNodeId === nodeId ? null : s.rootNodeId,
        transcript: s.transcript,
      },
      { actor: "expert", action: "reject_node", nodeId },
      now,
    ),
  );
}

export function setRoot(s: DraftSession, nodeId: string, now: number): DraftResult {
  const node = s.nodes[nodeId];
  if (!node || node.status === "rejected") return fail(s, "not_found");
  return ok(
    commit(
      s,
      { nodes: s.nodes, order: s.order, rootNodeId: nodeId, transcript: s.transcript },
      { actor: "expert", action: "set_root", nodeId },
      now,
    ),
  );
}

export function undo(s: DraftSession, now: number): DraftResult {
  const prev = s.undoStack[s.undoStack.length - 1];
  if (!prev) return fail(s, "nothing_to_undo");
  return ok({
    ...s,
    ...prev,
    undoStack: s.undoStack.slice(0, -1),
    redoStack: [...s.redoStack, snapshot(s)].slice(-MAX_HISTORY),
    log: [...s.log, { at: now, actor: "expert" as const, action: "undo" }].slice(-MAX_LOG),
  });
}

export function redo(s: DraftSession, now: number): DraftResult {
  const next = s.redoStack[s.redoStack.length - 1];
  if (!next) return fail(s, "nothing_to_redo");
  return ok({
    ...s,
    ...next,
    redoStack: s.redoStack.slice(0, -1),
    undoStack: [...s.undoStack, snapshot(s)].slice(-MAX_HISTORY),
    log: [...s.log, { at: now, actor: "expert" as const, action: "redo" }].slice(-MAX_LOG),
  });
}
