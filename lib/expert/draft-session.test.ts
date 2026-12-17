import { describe, expect, it } from "vitest";
import {
  addSnippet,
  confirmNode,
  createDraftSession,
  expertUpsertNode,
  MAX_NODES,
  MAX_TEXT,
  proposeNode,
  redo,
  rejectNode,
  setRoot,
  undo,
  type DraftResult,
  type DraftSession,
  type NodeInput,
} from "./draft-session";

const NOW = 1_700_000_000_000;
const q = (id: string, text = "Is it urgent?", extra: Partial<NodeInput> = {}): NodeInput => ({
  id,
  node_type: "question",
  question_text: text,
  ...extra,
});

function must(r: DraftResult): DraftSession {
  if (!r.ok) throw new Error(`unexpected rejection: ${r.reason}`);
  return r.session;
}

function withSnippets(): DraftSession {
  let s = createDraftSession("b1", "owner-1");
  s = must(addSnippet(s, { id: "e1", speaker: "expert", text: "I always check urgency first." }));
  s = must(addSnippet(s, { id: "i1", speaker: "interviewer", text: "What do you check first?" }));
  s = must(
    addSnippet(s, {
      id: "f1",
      speaker: "source",
      text: "Protocol page 12",
      sourceRef: { kind: "file", id: "doc", page: 12 },
    }),
  );
  return s;
}

describe("transcript", () => {
  it("rejects empty, oversize and duplicate snippets", () => {
    const s = withSnippets();
    expect(addSnippet(s, { id: "x", speaker: "expert", text: "   " })).toMatchObject({
      ok: false,
      reason: "empty_text",
    });
    expect(
      addSnippet(s, { id: "x", speaker: "expert", text: "a".repeat(MAX_TEXT * 2 + 1) }),
    ).toMatchObject({ ok: false, reason: "too_long" });
    expect(addSnippet(s, { id: "e1", speaker: "expert", text: "again" })).toMatchObject({
      ok: false,
      reason: "duplicate_snippet",
    });
  });
});

describe("AI proposals (anti-hallucination)", () => {
  it("rejects a proposal with no evidence", () => {
    expect(proposeNode(withSnippets(), q("n1"), [], NOW)).toMatchObject({
      ok: false,
      reason: "missing_evidence",
    });
  });

  it("rejects evidence that does not exist in the transcript", () => {
    expect(proposeNode(withSnippets(), q("n1"), ["nope"], NOW)).toMatchObject({
      ok: false,
      reason: "unknown_evidence",
    });
  });

  it("rejects evidence written only by the interviewer", () => {
    expect(proposeNode(withSnippets(), q("n1"), ["i1"], NOW)).toMatchObject({
      ok: false,
      reason: "evidence_not_from_expert_or_source",
    });
  });

  it("accepts expert or source evidence and creates a pending ghost node", () => {
    const s = must(proposeNode(withSnippets(), q("n1"), ["e1", "i1"], NOW));
    expect(s.nodes.n1).toMatchObject({
      origin: "ai_draft",
      status: "pending",
      expertTouched: false,
    });
    expect(s.order).toEqual(["n1"]);
    expect(must(proposeNode(withSnippets(), q("n2"), ["f1"], NOW)).nodes.n2.status).toBe("pending");
  });

  it("lets the AI revise its own pending proposal", () => {
    let s = must(proposeNode(withSnippets(), q("n1", "first"), ["e1"], NOW));
    s = must(proposeNode(s, q("n1", "second"), ["e1"], NOW + 1));
    expect(s.nodes.n1.question_text).toBe("second");
    expect(s.order).toEqual(["n1"]);
  });

  it("validates node shape and size", () => {
    const s = withSnippets();
    expect(proposeNode(s, q(""), ["e1"], NOW)).toMatchObject({ ok: false, reason: "invalid_node" });
    expect(proposeNode(s, q("n1", "x".repeat(MAX_TEXT + 1)), ["e1"], NOW)).toMatchObject({
      ok: false,
      reason: "too_long",
    });
    expect(proposeNode(s, { id: "n1", node_type: "bogus" as never }, ["e1"], NOW)).toMatchObject({
      ok: false,
      reason: "invalid_node",
    });
  });

  it("enforces the node cap", () => {
    let s = withSnippets();
    s = { ...s, order: Array.from({ length: MAX_NODES }, (_, i) => `x${i}`) };
    expect(proposeNode(s, q("extra"), ["e1"], NOW)).toMatchObject({
      ok: false,
      reason: "too_many_nodes",
    });
  });
});

describe("expert authority", () => {
  it("never lets the AI overwrite a node the expert edited", () => {
    let s = must(proposeNode(withSnippets(), q("n1", "AI wording"), ["e1"], NOW));
    s = must(expertUpsertNode(s, q("n1", "Expert wording"), NOW + 1));
    const r = proposeNode(s, q("n1", "AI tries again"), ["e1"], NOW + 2);
    expect(r).toMatchObject({ ok: false, reason: "expert_locked" });
    expect(s.nodes.n1.question_text).toBe("Expert wording");
    expect(s.nodes.n1).toMatchObject({
      status: "confirmed",
      expertTouched: true,
      origin: "ai_draft",
    });
  });

  it("never lets the AI overwrite a confirmed or rejected node", () => {
    let s = must(proposeNode(withSnippets(), q("n1"), ["e1"], NOW));
    s = must(confirmNode(s, "n1", NOW + 1));
    expect(proposeNode(s, q("n1", "changed"), ["e1"], NOW + 2)).toMatchObject({
      ok: false,
      reason: "resolved_locked",
    });
    s = must(rejectNode(s, "n1", NOW + 3));
    expect(proposeNode(s, q("n1", "changed"), ["e1"], NOW + 4)).toMatchObject({
      ok: false,
      reason: "expert_locked",
    });
  });

  it("merges partial expert edits without wiping other fields", () => {
    let s = must(
      expertUpsertNode(
        createDraftSession("b", "o"),
        q("n1", "Is it urgent?", { if_true_node_id: "o1" }),
        NOW,
      ),
    );
    s = must(
      expertUpsertNode(s, { id: "n1", node_type: "question", if_false_node_id: "o2" }, NOW + 1),
    );
    expect(s.nodes.n1).toMatchObject({
      question_text: "Is it urgent?",
      if_true_node_id: "o1",
      if_false_node_id: "o2",
      origin: "expert",
    });
  });

  it("confirm and reject report missing or already-resolved nodes", () => {
    const s = withSnippets();
    expect(confirmNode(s, "ghost", NOW)).toMatchObject({ ok: false, reason: "not_found" });
    expect(rejectNode(s, "ghost", NOW)).toMatchObject({ ok: false, reason: "not_found" });
    const p = must(proposeNode(s, q("n1"), ["e1"], NOW));
    const c = must(confirmNode(p, "n1", NOW));
    expect(confirmNode(c, "n1", NOW)).toMatchObject({ ok: false, reason: "resolved_locked" });
  });

  it("clears the root when the root node is rejected", () => {
    let s = must(expertUpsertNode(createDraftSession("b", "o"), q("n1"), NOW));
    s = must(setRoot(s, "n1", NOW));
    expect(s.rootNodeId).toBe("n1");
    s = must(rejectNode(s, "n1", NOW + 1));
    expect(s.rootNodeId).toBeNull();
    expect(setRoot(s, "n1", NOW + 2)).toMatchObject({ ok: false, reason: "not_found" });
  });
});

describe("undo / redo and audit log", () => {
  it("undoes and redoes changes and records who did what", () => {
    let s = must(proposeNode(withSnippets(), q("n1"), ["e1"], NOW));
    s = must(confirmNode(s, "n1", NOW + 1));
    expect(s.nodes.n1.status).toBe("confirmed");
    s = must(undo(s, NOW + 2));
    expect(s.nodes.n1.status).toBe("pending");
    s = must(redo(s, NOW + 3));
    expect(s.nodes.n1.status).toBe("confirmed");
    expect(s.log.map((l) => `${l.actor}:${l.action}`)).toEqual([
      "ai:propose_node",
      "expert:confirm_node",
      "expert:undo",
      "expert:redo",
    ]);
  });

  it("reports nothing to undo/redo and clears redo after a new change", () => {
    const s = createDraftSession("b", "o");
    expect(undo(s, NOW)).toMatchObject({ ok: false, reason: "nothing_to_undo" });
    expect(redo(s, NOW)).toMatchObject({ ok: false, reason: "nothing_to_redo" });
    let t = must(expertUpsertNode(s, q("n1"), NOW));
    t = must(undo(t, NOW + 1));
    t = must(expertUpsertNode(t, q("n2"), NOW + 2));
    expect(redo(t, NOW + 3)).toMatchObject({ ok: false, reason: "nothing_to_redo" });
  });

  it("never mutates the previous session value", () => {
    const before = must(proposeNode(withSnippets(), q("n1"), ["e1"], NOW));
    const frozen = JSON.stringify(before);
    must(confirmNode(before, "n1", NOW + 1));
    expect(JSON.stringify(before)).toBe(frozen);
  });
});
