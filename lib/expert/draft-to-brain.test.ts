import { describe, expect, it } from "vitest";
import { buildBrainFromDraft } from "./draft-to-brain";
import {
  addSnippet,
  confirmNode,
  createDraftSession,
  expertUpsertNode,
  proposeNode,
  rejectNode,
  setRoot,
  type DraftResult,
  type DraftSession,
} from "./draft-session";

const NOW = 1_700_000_000_000;
const META = {
  id: "brain-1",
  title: "Triage",
  category: "health",
  description: "d",
  created_at: NOW,
};

function must(r: DraftResult): DraftSession {
  if (!r.ok) throw new Error(`unexpected rejection: ${r.reason}`);
  return r.session;
}

function completeDraft(): DraftSession {
  let s = createDraftSession("brain-1", "owner-1");
  s = must(
    addSnippet(s, { id: "e1", speaker: "expert", text: "Urgent cases go straight to treatment." }, NOW),
  );
  s = must(
    expertUpsertNode(
      s,
      {
        id: "q1",
        node_type: "question",
        question_text: "Is it urgent?",
        if_true_node_id: "o1",
        if_false_node_id: "o2",
      },
      NOW,
    ),
  );
  s = must(
    expertUpsertNode(
      s,
      { id: "o1", node_type: "outcome", result_text: "Treat now", next_steps: "Call the team" },
      NOW,
    ),
  );
  s = must(
    expertUpsertNode(s, { id: "o2", node_type: "outcome", result_text: "Book follow-up" }, NOW),
  );
  return must(setRoot(s, "q1", NOW));
}

describe("buildBrainFromDraft", () => {
  it("builds a valid, ready brain from confirmed expert nodes", () => {
    const r = buildBrainFromDraft(completeDraft(), META);
    expect(r.summary).toEqual({ errors: 0, warnings: 0, ready: true });
    expect(r.brain.root_node_id).toBe("q1");
    expect(r.nodes.map((n) => n.id)).toEqual(["q1", "o1", "o2"]);
    expect(r.nodes.every((n) => n.brain_id === "brain-1" && n.localOwnerId === "owner-1")).toBe(
      true,
    );
    const outcome = r.nodes.find((n) => n.id === "o1")!;
    expect(outcome.question_text).toBeUndefined();
    expect("if_true_node_id" in outcome).toBe(false);
  });

  it("excludes pending ghost nodes and is not ready until the expert resolves them", () => {
    let s = completeDraft();
    s = must(
      proposeNode(s, { id: "o3", node_type: "outcome", result_text: "Maybe refer" }, ["e1"], NOW),
    );
    const r = buildBrainFromDraft(s, META);
    expect(r.nodes.some((n) => n.id === "o3")).toBe(false);
    expect(r.pendingCount).toBe(1);
    expect(r.summary.ready).toBe(false);
    const done = buildBrainFromDraft(must(confirmNode(s, "o3", NOW)), META);
    expect(done.pendingCount).toBe(0);
    expect(done.nodes.some((n) => n.id === "o3")).toBe(true);
  });

  it("clears and reports links to rejected or pending nodes instead of keeping them", () => {
    const s = must(rejectNode(completeDraft(), "o2", NOW));
    const r = buildBrainFromDraft(s, META);
    expect(r.droppedLinks).toEqual([{ fromNodeId: "q1", branch: "no", targetNodeId: "o2" }]);
    expect(r.nodes.find((n) => n.id === "q1")!.if_false_node_id).toBeNull();
    expect(r.issues.some((i) => i.code === "missing-branch" || i.code === "dead-end")).toBe(false);
    expect(r.summary.ready).toBe(true);
  });

  it("reports validator errors for an incomplete draft", () => {
    const s = must(
      expertUpsertNode(
        createDraftSession("brain-1", "o"),
        { id: "q1", node_type: "question", question_text: "Only a question?" },
        NOW,
      ),
    );
    const r = buildBrainFromDraft(s, META);
    expect(r.summary.ready).toBe(false);
    expect(r.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["no-root", "no-outcomes", "missing-branch"]),
    );
  });

  it("returns provenance as a sidecar and keeps the judgment-based flag", () => {
    let s = completeDraft();
    s = must(
      expertUpsertNode(
        s,
        {
          id: "o2",
          node_type: "outcome",
          result_text: "Book follow-up",
          judgment: { explained: false, exampleCaseIds: ["c1", "c2"] },
        },
        NOW,
      ),
    );
    const r = buildBrainFromDraft(s, META);
    expect(r.provenance.o2.judgment).toEqual({ explained: false, exampleCaseIds: ["c1", "c2"] });
    expect(r.provenance.q1).toMatchObject({ origin: "expert", expertTouched: true });
    expect("judgment" in (r.nodes.find((n) => n.id === "o2") as object)).toBe(false);
  });

  it("records the AI origin of an expert-confirmed proposal", () => {
    let s = createDraftSession("brain-1", "owner-1");
    s = must(addSnippet(s, { id: "e1", speaker: "expert", text: "Check urgency." }, NOW));
    s = must(
      proposeNode(s, { id: "q1", node_type: "question", question_text: "Urgent?" }, ["e1"], NOW),
    );
    s = must(confirmNode(s, "q1", NOW));
    const r = buildBrainFromDraft(s, META);
    expect(r.provenance.q1).toEqual({
      origin: "ai_draft",
      expertTouched: false,
      evidenceSnippetIds: ["e1"],
    });
  });
});
