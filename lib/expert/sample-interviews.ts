/**
 * Phase-2 fixtures: recorded-style sample interviews for the offline
 * pipeline proof (docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md §5, phase 2).
 *
 * These are SYNTHETIC transcripts written to look like recorded expert
 * interviews — real recorded interviews are still outstanding. Until those
 * exist, this file is the honesty boundary for the phase-2 gate claim.
 *
 * Every interview follows the same shape so the proof isolates the pipeline
 * behaviour, not fixture variety: an interviewer question, three expert
 * statements (one per rule), and one source document. Each domain supplies
 * its own wording; each variant (v0..v3) exercises a different flow:
 *
 *   v0 — AI proposes the questions, the expert authors the outcomes.
 *   v1 — AI proposes everything; the expert types over one ghost (edit).
 *   v2 — one proposal is grounded in a SOURCE snippet instead of expert speech.
 *   v3 — a "I just know" judgment sidecar plus a proposal the expert rejects.
 *
 * All variants also run three anti-hallucination probes (no evidence,
 * interviewer-only evidence, unknown evidence) and one overwrite probe
 * (AI tries to rewrite a node the expert touched) that must be rejected.
 */
import type { BrainIssue } from "../brain-validator";
import type { BrainMeta } from "./draft-to-brain";
import type { DraftRejection, NodeInput, TranscriptSnippet } from "./draft-session";
import { MIN_CASES_FOR_CLAIM } from "./replay-validation";
import type { ReplayCase } from "./replay-validation";

export type GapAction =
  | { type: "confirm"; nodeId: string }
  | { type: "author"; node: NodeInput }
  | { type: "setRoot"; nodeId: string };

export interface SampleInterview {
  id: string;
  domain: string;
  variant: string;
  meta: BrainMeta;
  transcript: TranscriptSnippet[];
  /** Anti-hallucination probes that MUST be rejected with these reasons. */
  probes: Array<{ input: NodeInput; evidence: string[]; expectReason: DraftRejection }>;
  /** Nodes the interviewer AI proposes — always with evidence ids. */
  proposals: Array<{ input: NodeInput; evidence: string[] }>;
  /** Nodes the expert types directly (confirmed, expertTouched). */
  expertNodes: NodeInput[];
  /** Expert edits typed over existing (often AI-drafted) nodes. */
  expertEdits: NodeInput[];
  /** AI overwrite attempts that MUST be rejected with these reasons. */
  overwriteProbes: Array<{ input: NodeInput; evidence: string[]; expectReason: DraftRejection }>;
  /** Scripted expert answers to the stub interviewer's gap questions, in order. */
  gapPlan: GapAction[];
  /** The gap-question codes the stub interviewer is expected to ask, in order. */
  expectedAskCodes: BrainIssue["code"][];
  confirmIds: string[];
  rejectIds: string[];
  rootId: string;
  replayCases: ReplayCase[];
  expectedReplay: { matches: number; total: number; sufficient: boolean };
  /** Node whose judgment note must survive in the sidecar only. */
  expectJudgmentSidecarFor?: string;
}

interface DomainTexts {
  domain: string;
  category: string;
  title: string;
  description: string;
  q1: string;
  q2: string;
  o1: string;
  o1Steps: string;
  o2: string;
  o3: string;
  e1: string;
  e2: string;
  e3: string;
  source: string;
  sourceLabel: string;
}

const DOMAINS: DomainTexts[] = [
  {
    domain: "triage",
    category: "health",
    title: "Walk-in triage walkthrough",
    description: "How an experienced nurse decides what a walk-in patient needs first.",
    q1: "Is the patient breathing on their own?",
    q2: "Does the patient respond when you speak to them?",
    o1: "Start the emergency protocol and call the resuscitation team",
    o1Steps: "Call the team, keep the airway clear, stay with the patient.",
    o2: "Monitor vitals every fifteen minutes",
    o3: "Escalate to the on-call physician",
    e1: "If the patient is not breathing on their own, I go straight to the emergency protocol and call the resuscitation team.",
    e2: "A patient who is breathing and answers when I speak gets monitored, vitals every fifteen minutes.",
    e3: "Someone who is breathing but does not respond at all gets escalated to the on-call physician, every time.",
    source: "Triage protocol, page 12: breathing but unresponsive patients require physician escalation.",
    sourceLabel: "triage-protocol.pdf",
  },
  {
    domain: "laptop",
    category: "tech",
    title: "Laptop will not start",
    description: "A repair technician's first three checks when a laptop seems dead.",
    q1: "Does the laptop power on at all — any light or sound?",
    q2: "Does the fan spin up for a moment when you press power?",
    o1: "Book a motherboard diagnostic",
    o1Steps: "Back up the disk if possible before the bench test.",
    o2: "Reapply thermal paste and clean the fan",
    o3: "Test the power adapter with a multimeter",
    e1: "No lights, no sound, nothing — that is a motherboard diagnostic, book it.",
    e2: "If it powers on and the fan spins up briefly then dies, I reapply the thermal paste and clean the fan.",
    e3: "Power light on but the fan never spins means the adapter gets tested with a multimeter first.",
    source: "Repair bench notes, page 12: always test the adapter before replacing boards.",
    sourceLabel: "bench-notes.pdf",
  },
  {
    domain: "plant",
    category: "gardening",
    title: "Sick houseplant rescue",
    description: "A nursery grower's routine for a struggling houseplant.",
    q1: "Is the soil dry two knuckles deep?",
    q2: "Are the leaves yellowing as well?",
    o1: "Water thoroughly and let it drain",
    o1Steps: "Water until it runs from the drainage holes, then empty the saucer.",
    o2: "Check the roots for rot before any more water",
    o3: "Move it to brighter indirect light",
    e1: "Dry soil two knuckles down means water it thoroughly and let it drain.",
    e2: "Wet soil with yellowing leaves — check the roots for rot before any more water.",
    e3: "Moist soil, no yellowing, but straggly growth goes to brighter indirect light.",
    source: "Nursery care sheet, page 12: yellowing plus wet soil indicates root rot check.",
    sourceLabel: "care-sheet.pdf",
  },
  {
    domain: "hiring",
    category: "hiring",
    title: "Screening for licensed roles",
    description: "How a hiring manager screens applicants for a certified position.",
    q1: "Does the candidate already hold the required certification?",
    q2: "Can they obtain it within three months?",
    o1: "Advance to the panel interview",
    o1Steps: "Send the panel pack and schedule within the week.",
    o2: "Advance pending certification",
    o3: "Reject for this role",
    e1: "Certification in hand means they advance to the panel interview, no exceptions.",
    e2: "No certificate yet but they can get it within three months, they advance pending certification.",
    e3: "No certificate and no realistic path to one in three months, reject for this role.",
    source: "Hiring policy, page 12: pending-certification advances require a written date.",
    sourceLabel: "hiring-policy.pdf",
  },
  {
    domain: "budget",
    category: "finance",
    title: "Team budget approvals",
    description: "A team lead's rules for approving spending requests.",
    q1: "Is the request within the approved budget line?",
    q2: "Is the spend reversible within one quarter?",
    o1: "Approve and log it against the line",
    o1Steps: "Log it the same day so the monthly report stays honest.",
    o2: "Approve as a pilot with a review date",
    o3: "Escalate to the budget committee",
    e1: "Within the approved line, I approve and log it against the line.",
    e2: "Over the line but reversible within a quarter, approve as a pilot with a review date.",
    e3: "Over the line and not reversible goes to the budget committee, not me.",
    source: "Finance handbook, page 12: pilots always carry an explicit review date.",
    sourceLabel: "finance-handbook.pdf",
  },
];

const BASE = 1_700_000_000_000;

const questionNode = (id: string, text: string, yes: string, no: string): NodeInput => ({
  id,
  node_type: "question",
  question_text: text,
  if_true_node_id: yes,
  if_false_node_id: no,
});

const outcomeNode = (id: string, text: string, steps?: string): NodeInput => ({
  id,
  node_type: "outcome",
  result_text: text,
  ...(steps ? { next_steps: steps } : {}),
});

/** Replay paths: A={q1 yes}→o1, B={q1 no, q2 yes}→o2, C={q1 no, q2 no}→o3. */
function replayFor(v: 0 | 1 | 2 | 3): {
  cases: ReplayCase[];
  matches: number;
  total: number;
  sufficient: boolean;
} {
  const cases: ReplayCase[] = [];
  let n = 0;
  const add = (count: number, answers: Record<string, boolean>, expected: string): void => {
    for (let i = 0; i < count; i++) {
      n += 1;
      cases.push({ id: `c${n}`, answers, expectedOutcomeId: expected });
    }
  };
  switch (v) {
    case 0:
      add(4, { q1: true }, "o1");
      add(4, { q1: false, q2: true }, "o2");
      add(4, { q1: false, q2: false }, "o3");
      break;
    case 1:
      add(5, { q1: true }, "o1");
      add(3, { q1: false, q2: true }, "o2");
      add(1, { q1: false, q2: true }, "o3"); // the expert disagreed with the brain once
      add(3, { q1: false, q2: false }, "o3");
      break;
    case 2:
      add(3, { q1: true }, "o1");
      add(1, { q1: true }, "o2"); // mismatch
      add(4, { q1: false, q2: true }, "o2");
      add(1, { q1: false, q2: false }, "o3");
      add(1, { q1: false, q2: false }, "o1"); // mismatch
      break;
    case 3:
      add(3, { q1: true }, "o1");
      add(3, { q1: false, q2: true }, "o2");
      add(2, { q1: false, q2: false }, "o3");
      break;
  }
  // The brain's real outcome for the answers this case recorded.
  const reached = (c: ReplayCase): string =>
    c.answers.q1 ? "o1" : c.answers.q2 ? "o2" : "o3";
  const matches = cases.filter((c) => reached(c) === c.expectedOutcomeId).length;
  return {
    cases,
    matches,
    total: cases.length,
    sufficient: cases.length >= MIN_CASES_FOR_CLAIM,
  };
}

const PROBES: SampleInterview["probes"] = [
  { input: questionNode("px", "Probe with no evidence", "o1", "o2"), evidence: [], expectReason: "missing_evidence" },
  { input: questionNode("py", "Probe citing only the interviewer", "o1", "o2"), evidence: ["i1"], expectReason: "evidence_not_from_expert_or_source" },
  { input: questionNode("pz", "Probe citing an unknown snippet", "o1", "o2"), evidence: ["ghost-404"], expectReason: "unknown_evidence" },
];

function buildVariant(t: DomainTexts, v: 0 | 1 | 2 | 3): SampleInterview {
  const id = `${t.domain}-v${v}`;
  const meta: BrainMeta = {
    id: `brain-${id}`,
    title: t.title,
    category: t.category,
    description: t.description,
    created_at: BASE,
  };
  const transcript: TranscriptSnippet[] = [
    { id: "i1", speaker: "interviewer", text: "Walk me through the first thing you check." },
    { id: "e1", speaker: "expert", text: t.e1 },
    { id: "e2", speaker: "expert", text: t.e2 },
    { id: "e3", speaker: "expert", text: t.e3 },
    {
      id: "s1",
      speaker: "source",
      text: t.source,
      sourceRef: { kind: "file", id: "protocol-doc", label: t.sourceLabel, page: 12 },
    },
  ];
  const q1 = questionNode("q1", t.q1, "o1", "q2");
  const q2 = questionNode("q2", t.q2, "o2", "o3");
  const o1 = outcomeNode("o1", t.o1, t.o1Steps);
  const o2 = outcomeNode("o2", t.o2);
  const o3 = outcomeNode("o3", t.o3);
  const replay = replayFor(v);

  const base: Omit<SampleInterview, "proposals" | "expertNodes" | "expertEdits" | "overwriteProbes" | "gapPlan" | "expectedAskCodes" | "confirmIds" | "rejectIds" | "expectJudgmentSidecarFor"> = {
    id,
    domain: t.domain,
    variant: `v${v}`,
    meta,
    transcript,
    probes: PROBES,
    rootId: "q1",
    replayCases: replay.cases,
    expectedReplay: { matches: replay.matches, total: replay.total, sufficient: replay.sufficient },
  };

  switch (v) {
    case 0:
      return {
        ...base,
        proposals: [
          { input: q1, evidence: ["e1"] },
          { input: q2, evidence: ["e2", "i1"] },
        ],
        expertNodes: [o1, o2, o3],
        expertEdits: [],
        overwriteProbes: [
          { input: outcomeNode("o1", "AI tries to rewrite the outcome"), evidence: ["e1"], expectReason: "expert_locked" },
        ],
        gapPlan: [
          { type: "confirm", nodeId: "q1" },
          { type: "confirm", nodeId: "q2" },
          { type: "setRoot", nodeId: "q1" },
        ],
        expectedAskCodes: ["no-root", "no-root", "no-root"],
        confirmIds: ["q1", "q2"],
        rejectIds: [],
      };
    case 1:
      return {
        ...base,
        proposals: [
          { input: q1, evidence: ["e1"] },
          { input: q2, evidence: ["e2"] },
          { input: o1, evidence: ["e1"] },
          { input: o2, evidence: ["e2", "i1"] },
          { input: o3, evidence: ["e3"] },
        ],
        expertNodes: [],
        expertEdits: [
          // Typing over the ghost: confirms it and locks it from the AI.
          outcomeNode("o2", `${t.o2} — but write the numbers down as you go`, "Keep a written record."),
        ],
        overwriteProbes: [
          { input: outcomeNode("o2", "AI tries to undo the expert's edit"), evidence: ["e2"], expectReason: "expert_locked" },
        ],
        gapPlan: [
          { type: "confirm", nodeId: "q1" },
          { type: "confirm", nodeId: "o1" },
          { type: "confirm", nodeId: "q2" },
          { type: "confirm", nodeId: "o3" },
          { type: "setRoot", nodeId: "q1" },
        ],
        expectedAskCodes: ["no-root", "no-root", "no-root", "no-root", "no-root"],
        confirmIds: ["q1", "o1", "o2", "q2", "o3"],
        rejectIds: [],
      };
    case 2:
      return {
        ...base,
        proposals: [
          { input: q1, evidence: ["e1"] },
          { input: q2, evidence: ["e2", "i1"] },
          // Grounded in the source document instead of expert speech.
          { input: o3, evidence: ["s1"] },
        ],
        expertNodes: [o1, o2],
        expertEdits: [],
        overwriteProbes: [
          { input: outcomeNode("o1", "AI tries to rewrite the outcome"), evidence: ["e1"], expectReason: "expert_locked" },
        ],
        gapPlan: [
          { type: "confirm", nodeId: "q1" },
          { type: "confirm", nodeId: "q2" },
          { type: "confirm", nodeId: "o3" },
          { type: "setRoot", nodeId: "q1" },
        ],
        expectedAskCodes: ["no-root", "no-root", "no-root", "no-root"],
        confirmIds: ["q1", "q2", "o3"],
        rejectIds: [],
      };
    case 3:
      return {
        ...base,
        proposals: [
          { input: q1, evidence: ["e1"] },
          { input: q2, evidence: ["e2"] },
          // A plausible-sounding extra rule the expert rejects.
          { input: outcomeNode("o4", "Refer to the specialist manual"), evidence: ["e3"] },
        ],
        expertNodes: [
          o1,
          o2,
          {
            ...o3,
            judgment: { explained: false, exampleCaseIds: ["case-2019-04", "case-2021-11"] },
          },
        ],
        expertEdits: [],
        overwriteProbes: [
          { input: outcomeNode("o3", "AI tries to rewrite the judgment outcome"), evidence: ["e3"], expectReason: "expert_locked" },
        ],
        gapPlan: [
          { type: "confirm", nodeId: "q1" },
          { type: "confirm", nodeId: "q2" },
          { type: "setRoot", nodeId: "q1" },
        ],
        expectedAskCodes: ["no-root", "no-root", "no-root"],
        confirmIds: ["q1", "q2"],
        rejectIds: ["o4"],
        expectJudgmentSidecarFor: "o3",
      };
  }
}

export const SAMPLE_INTERVIEWS: SampleInterview[] = DOMAINS.flatMap((t) =>
  ([0, 1, 2, 3] as const).map((v) => buildVariant(t, v)),
);
