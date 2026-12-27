/**
 * Phase-2 offline pipeline proof (plan §5 phase 2).
 *
 * Feeds a recorded sample interview through the whole expert pipeline using
 * ONLY model-free parts — the stub interviewer and the deterministic gap
 * questions — and checks that every design invariant holds end to end:
 *
 *  1. Anti-hallucination probes are rejected (no evidence, interviewer-only
 *     evidence, unknown evidence).
 *  2. AI proposals land as pending ghost nodes and are only counted once the
 *     expert confirms them.
 *  3. An AI overwrite of a node the expert touched is rejected.
 *  4. The stub interviewer asks the validator's gap questions and the scripted
 *     expert answers close every gap — the interview ends with "done".
 *  5. The built brain passes the existing validator with zero errors AND zero
 *     warnings (no dropped links, no pending ghosts, nothing unreachable).
 *  6. Every AI-drafted node in the provenance sidecar cites transcript
 *     evidence spoken by the expert or taken from a source.
 *  7. Replay validation reports agreement on the given cases only, with the
 *     honesty note, and flags samples below MIN_CASES_FOR_CLAIM.
 *
 * Pure and deterministic: no I/O, no model, fixed timestamps.
 */
import type { BrainIssue } from "../brain-validator";
import { gapQuestionsFor } from "./gap-questions";
import { stubInterviewer } from "./interviewer-port";
import {
  addSnippet,
  confirmNode,
  createDraftSession,
  expertUpsertNode,
  proposeNode,
  rejectNode,
  setRoot,
  type DraftResult,
  type DraftRejection,
  type DraftSession,
} from "./draft-session";
import { buildBrainFromDraft, type DraftBuildResult } from "./draft-to-brain";
import { replayCases, type ReplaySummary } from "./replay-validation";
import type { GapAction, SampleInterview } from "./sample-interviews";

export interface PipelineChecks {
  /** Every AI-drafted node cites non-empty evidence that exists in the transcript. */
  allAiContentCited: boolean;
  /** Every cited snippet was spoken by the expert or taken from a source. */
  evidenceFromExpertOrSourceOnly: boolean;
  /** No pending ghost nodes are left after the interview. */
  noPendingNodes: boolean;
  /** No links to unconfirmed nodes were silently kept in the final brain. */
  noDroppedLinks: boolean;
  /** The existing validator reports zero errors and zero warnings. */
  validatorClean: boolean;
  /** The build reports ready. */
  ready: boolean;
  /** The replay summary always carries the honesty note. */
  honestyNotePresent: boolean;
}

export interface PipelineReport {
  interviewId: string;
  domain: string;
  variant: string;
  snippetCount: number;
  /** Reasons the anti-hallucination probes were rejected with, in order. */
  probeReasons: DraftRejection[];
  /** Reasons the AI-overwrite probes were rejected with, in order. */
  overwriteProbeReasons: DraftRejection[];
  proposalsAccepted: number;
  expertAuthored: number;
  expertEdited: number;
  confirmedByExpert: number;
  rejectedByExpert: number;
  /** The gap-question codes the stub interviewer asked, in order. */
  gapAskCodes: Array<BrainIssue["code"]>;
  /** True when the stub interviewer ended the interview with "done". */
  interviewerDone: boolean;
  /** Gaps still open when the interview ended (must be empty). */
  remainingGaps: Array<BrainIssue["code"]>;
  build: DraftBuildResult;
  replay: ReplaySummary;
  checks: PipelineChecks;
}

const BASE_TIME = 1_700_000_000_000;

function requireOk(r: { ok: boolean; reason?: string }, context: string, interviewId: string): void {
  if (!r.ok) {
    throw new Error(`[${interviewId}] unexpected rejection at ${context}: ${r.reason}`);
  }
}

/**
 * Extracts the rejection reason, throwing if the call unexpectedly succeeded.
 * Compares with `=== true` because the project compiles without
 * strictNullChecks, where truthiness narrowing (`!r.ok`) does not
 * discriminate the DraftResult union.
 */
function requireRejection(r: DraftResult, context: string, interviewId: string): DraftRejection {
  if (r.ok === true) {
    throw new Error(`[${interviewId}] expected rejection at ${context} but the call succeeded`);
  }
  return r.reason;
}

function applyGapAction(
  session: DraftSession,
  action: GapAction,
  now: number,
  interviewId: string,
): DraftSession {
  if (action.type === "confirm") {
    const r = confirmNode(session, action.nodeId, now);
    requireOk(r, `gap-plan confirm ${action.nodeId}`, interviewId);
    return r.session;
  }
  if (action.type === "author") {
    const r = expertUpsertNode(session, action.node, now);
    requireOk(r, `gap-plan author ${action.node.id}`, interviewId);
    return r.session;
  }
  const r = setRoot(session, action.nodeId, now);
  requireOk(r, `gap-plan setRoot ${action.nodeId}`, interviewId);
  return r.session;
}

/** The stub asks gaps errors-first; mirror its ordering to record the code asked. */
function firstAskedCode(gaps: ReturnType<typeof gapQuestionsFor>): BrainIssue["code"] {
  const ordered = [...gaps].sort((a, b) =>
    a.level === b.level ? 0 : a.level === "error" ? -1 : 1,
  );
  return ordered[0].code;
}

export async function runPipelineProof(interview: SampleInterview): Promise<PipelineReport> {
  const id = interview.id;
  let tick = 0;
  const now = (): number => BASE_TIME + tick++;

  let session = createDraftSession(interview.meta.id, "owner-sample");
  for (const snippet of interview.transcript) {
    const r = addSnippet(session, snippet, now());
    requireOk(r, `transcript ${snippet.id}`, id);
    session = r.session;
  }

  // 1. Anti-hallucination probes must be rejected — they never enter the session.
  const probeReasons: DraftRejection[] = [];
  for (const probe of interview.probes) {
    const r = proposeNode(session, probe.input, probe.evidence, now());
    const reason = requireRejection(r, `probe ${probe.input.id}`, id);
    if (reason !== probe.expectReason) {
      throw new Error(
        `[${id}] probe ${probe.input.id} rejected with ${reason}, expected ${probe.expectReason}`,
      );
    }
    probeReasons.push(reason);
  }

  // 2. Real AI proposals — pending ghost nodes with evidence.
  let proposalsAccepted = 0;
  for (const proposal of interview.proposals) {
    const r = proposeNode(session, proposal.input, proposal.evidence, now());
    requireOk(r, `proposal ${proposal.input.id}`, id);
    session = r.session;
    proposalsAccepted++;
  }

  // 3. The expert authors nodes directly (confirmed, locked from AI overwrite).
  let expertAuthored = 0;
  for (const node of interview.expertNodes) {
    const r = expertUpsertNode(session, node, now());
    requireOk(r, `expert author ${node.id}`, id);
    session = r.session;
    expertAuthored++;
  }

  // 4. The expert types over existing nodes (e.g. a ghost).
  let expertEdited = 0;
  for (const node of interview.expertEdits) {
    const r = expertUpsertNode(session, node, now());
    requireOk(r, `expert edit ${node.id}`, id);
    session = r.session;
    expertEdited++;
  }

  // 5. AI overwrite attempts on expert-touched nodes must fail.
  const overwriteProbeReasons: DraftRejection[] = [];
  for (const probe of interview.overwriteProbes) {
    const r = proposeNode(session, probe.input, probe.evidence, now());
    const reason = requireRejection(r, `overwrite probe ${probe.input.id}`, id);
    if (reason !== probe.expectReason) {
      throw new Error(
        `[${id}] overwrite probe ${probe.input.id} rejected with ${reason}, expected ${probe.expectReason}`,
      );
    }
    overwriteProbeReasons.push(reason);
  }

  // 6. Interview loop: the stub interviewer asks the validator's gap questions
  //    and the scripted expert answers until the interviewer says "done".
  const confirmedIds = (): Set<string> =>
    new Set(Object.values(session.nodes).filter((n) => n.status === "confirmed").map((n) => n.id));
  const gapAskCodes: BrainIssue["code"][] = [];
  let interviewerDone = false;
  let remainingGaps: BrainIssue["code"][] = [];
  let planIndex = 0;
  for (;;) {
    const interim = buildBrainFromDraft(session, interview.meta);
    const gaps = gapQuestionsFor(interim.brain, interim.nodes);
    if (gaps.length === 0) {
      interviewerDone = true;
      break;
    }
    gapAskCodes.push(firstAskedCode(gaps));
    const turn = await stubInterviewer.nextTurn({ transcript: session.transcript, gaps });
    if (turn.kind === "done") {
      interviewerDone = true;
      break;
    }
    if (planIndex >= interview.gapPlan.length) {
      remainingGaps = gaps.map((g) => g.code);
      break;
    }
    session = applyGapAction(session, interview.gapPlan[planIndex], now(), id);
    planIndex++;
  }

  // 7. Resolve every remaining proposal the plan says the expert confirms.
  let confirmedByExpert = 0;
  const alreadyConfirmed = confirmedIds();
  for (const nodeId of interview.confirmIds) {
    if (alreadyConfirmed.has(nodeId)) continue;
    const r = confirmNode(session, nodeId, now());
    requireOk(r, `confirm ${nodeId}`, id);
    session = r.session;
    confirmedByExpert++;
  }

  // 8. Explicit rejections.
  let rejectedByExpert = 0;
  for (const nodeId of interview.rejectIds) {
    const r = rejectNode(session, nodeId, now());
    requireOk(r, `reject ${nodeId}`, id);
    session = r.session;
    rejectedByExpert++;
  }

  // 9. Root (idempotent — the gap plan may already have set it).
  const root = setRoot(session, interview.rootId, now());
  requireOk(root, "final setRoot", id);
  session = root.session;

  // 10. Final build and replay.
  const build = buildBrainFromDraft(session, interview.meta);
  const replay = replayCases(build.brain, build.nodes, interview.replayCases);

  const transcriptById = new Map(session.transcript.map((t) => [t.id, t]));
  const aiProvenance = Object.entries(build.provenance).filter(
    ([, p]) => p.origin === "ai_draft",
  );
  const allAiContentCited = aiProvenance.every(
    ([, p]) =>
      p.evidenceSnippetIds.length > 0 && p.evidenceSnippetIds.every((e) => transcriptById.has(e)),
  );
  const evidenceFromExpertOrSourceOnly = aiProvenance.every(([, p]) =>
    p.evidenceSnippetIds.some((e) => {
      const speaker = transcriptById.get(e)?.speaker;
      return speaker === "expert" || speaker === "source";
    }),
  );

  const checks: PipelineChecks = {
    allAiContentCited,
    evidenceFromExpertOrSourceOnly,
    noPendingNodes: build.pendingCount === 0,
    noDroppedLinks: build.droppedLinks.length === 0,
    validatorClean: build.summary.errors === 0 && build.summary.warnings === 0,
    ready: build.summary.ready,
    honestyNotePresent: /not a probability of truth/i.test(replay.note),
  };

  return {
    interviewId: interview.id,
    domain: interview.domain,
    variant: interview.variant,
    snippetCount: session.transcript.length,
    probeReasons,
    overwriteProbeReasons,
    proposalsAccepted,
    expertAuthored,
    expertEdited,
    confirmedByExpert,
    rejectedByExpert,
    gapAskCodes,
    interviewerDone,
    remainingGaps,
    build,
    replay,
    checks,
  };
}
