import { describe, expect, it } from "vitest";
import { validateBrain } from "../brain-validator";
import { expertUpsertNode, proposeNode, setRoot } from "./draft-session";
import {
  addTranscriptFile,
  addTranscriptText,
  createSidebarSession,
  MAX_INTAKE_BYTES,
  resolveGhost,
  saveDraft,
  undo,
} from "./interview-flow";
import { suggestFromTranscript } from "./rule-based-interviewer";

const TRANSCRIPT = [
  "[interviewer] Walk me through the first thing you check.",
  "[expert] Is the patient breathing on their own?",
  "[expert] If not, start the emergency protocol and call the resuscitation team.",
  "[expert] If yes, monitor vitals every fifteen minutes.",
  "[source triage-protocol.pdf p12] Escalation is mandatory.",
].join("\n");

function interviewedSession() {
  let s = createSidebarSession("owner-1");
  const t = addTranscriptText(s, TRANSCRIPT);
  if (!t.ok) throw new Error(t.errors.join("; "));
  s = t.session;
  const g = suggestFromTranscript(s, 1_700_000_000_000);
  if (!g.proposed.length) throw new Error("no suggestions");
  return { session: g.session, proposed: g.proposed };
}

describe("addTranscriptText", () => {
  it("adds every valid line and reports bad lines without aborting the good ones", () => {
    const s = createSidebarSession("owner-1");
    const r = addTranscriptText(s, "[expert] Good line.\n[nonsense] Bad line.");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBe(1);
    expect(r.session.transcript).toHaveLength(1);
  });

  it("fails when nothing could be added and lists the problems", () => {
    const s = createSidebarSession("owner-1");
    const r = addTranscriptText(s, "no tags at all");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.includes("unknown_speaker"))).toBe(true);
  });
});

describe("resolveGhost", () => {
  it("confirms, edits and rejects ghost proposals", () => {
    const { session } = interviewedSession();
    const ghostId = "sug-t2";
    const edited = resolveGhost(
      session,
      { kind: "edit", input: { id: ghostId, node_type: "question", question_text: "Is the patient breathing on their own?" } },
      2,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.session.nodes[ghostId]).toMatchObject({ status: "confirmed", expertTouched: true });
    // The AI can no longer overwrite it.
    expect(
      proposeNode(edited.session, { id: ghostId, node_type: "question", question_text: "hijack" }, ["t2"], 3),
    ).toMatchObject({ ok: false, reason: "expert_locked" });
  });

  it("rejects a ghost and it stays out of the build", () => {
    const { session } = interviewedSession();
    const r = resolveGhost(session, { kind: "reject", nodeId: "sug-t2" }, 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.session.nodes["sug-t2"]?.status).toBe("rejected");
  });
});

describe("saveDraft", () => {
  it("blocks while ghost proposals are unresolved", () => {
    const { session } = interviewedSession();
    const r = saveDraft(session, { title: "Triage", category: "health", description: "d" }, "brain-1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.blockers.some((b) => b.includes("still waiting"))).toBe(true);
  });

  it("blocks without a title", () => {
    const { session } = interviewedSession();
    const r = saveDraft(session, { title: "  ", category: "", description: "" }, "brain-1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.blockers[0]).toMatch(/title/i);
  });

  it("saves a complete interview into a valid brain", () => {
    const { session, proposed } = interviewedSession();
    // Confirm every ghost, then wire the tree: q1 yes→o4 (monitor), no→o3 (emergency).
    let s = session;
    for (const id of proposed) {
      const r = resolveGhost(s, { kind: "confirm", nodeId: id }, 2);
      if (!r.ok) throw new Error(r.errors.join("; "));
      s = r.session;
    }
    const wired = expertUpsertNode(
      s,
      {
        id: "sug-t2",
        node_type: "question",
        question_text: "Is the patient breathing on their own?",
        if_true_node_id: "sug-t4",
        if_false_node_id: "sug-t3",
      },
      3,
    );
    if (!wired.ok) throw new Error(wired.reason);
    const rooted = setRoot(wired.session, "sug-t2", 4);
    if (!rooted.ok) throw new Error(rooted.reason);

    const r = saveDraft(rooted.session, { title: "Triage", category: "health", description: "Walk-in triage" }, "brain-1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.brain.title).toBe("Triage");
    expect(r.data.brain.root_node_id).toBe("sug-t2");
    expect(r.data.nodes.map((n) => n.id)).toEqual(["sug-t2", "sug-t3", "sug-t4"]);
    expect(validateBrain(r.data.brain, r.data.nodes)).toEqual([]);
    expect(r.issues).toEqual([]);
  });
});

describe("undo passthrough", () => {
  it("reverts the last ghost action", () => {
    const { session } = interviewedSession();
    const r = resolveGhost(session, { kind: "confirm", nodeId: "sug-t2" }, 2);
    if (!r.ok) throw new Error("unexpected");
    const back = undo(r.session, 3);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.session.nodes["sug-t2"]?.status).toBe("pending");
  });
});

describe("saveDraft vs broken topology (deep debugging)", () => {
  it("refuses to save a two-question loop the expert wired by accident", () => {
    const { session, proposed } = interviewedSession();
    let s = session;
    for (const id of proposed) {
      const r = resolveGhost(s, { kind: "confirm", nodeId: id }, 2);
      if (!r.ok) throw new Error(r.errors.join("; "));
      s = r.session;
    }
    // Wire q1.yes -> q2 and q2.yes -> q1: a loop that the old validator passed.
    const first = expertUpsertNode(
      s,
      {
        id: "sug-t2",
        node_type: "question",
        question_text: "Is the patient breathing on their own?",
        if_true_node_id: "sug-t3",
        if_false_node_id: "sug-t3",
      },
      3,
    );
    if (!first.ok) throw new Error(first.reason);
    const looped = expertUpsertNode(
      first.session,
      {
        id: "sug-t3",
        node_type: "question",
        question_text: "Are the vitals stable?",
        if_true_node_id: "sug-t2",
        if_false_node_id: "sug-t2",
      },
      4,
    );
    if (!looped.ok) throw new Error(looped.reason);
    const rooted = setRoot(looped.session, "sug-t2", 5);
    if (!rooted.ok) throw new Error(rooted.reason);
    const r = saveDraft(rooted.session, { title: "Looped", category: "", description: "" }, "brain-loop");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.blockers.some((b) => b.toLowerCase().includes("loop"))).toBe(true);
  });
});

describe("addTranscriptFile & multi-batch snippet id uniqueness", () => {
  it("imports valid transcript files and assigns non-colliding snippet ids across batches", () => {
    const s0 = createSidebarSession("owner-1");
    const first = addTranscriptText(s0, "[expert] First rule.");
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const jsonContent = JSON.stringify([
      { speaker: "interviewer", text: "What happens next?" },
      { speaker: "expert", text: "Escalate immediately." },
    ]);
    const second = addTranscriptFile(first.session, {
      filename: "notes.json",
      byteLength: Buffer.byteLength(jsonContent),
      content: jsonContent,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value).toBe(2);
    expect(second.session.transcript.map((item) => item.id)).toEqual(["t1", "t2", "t3"]);
  });

  it("rejects disallowed extensions and oversized files without altering the session", () => {
    const s0 = createSidebarSession("owner-1");
    const badExt = addTranscriptFile(s0, {
      filename: "transcript.exe",
      byteLength: 42,
      content: "[expert] Hello",
    });
    expect(badExt.ok).toBe(false);
    if (badExt.ok) return;
    expect(badExt.errors[0]).toMatch(/extension/i);
    expect(badExt.session.transcript).toHaveLength(0);

    const oversized = addTranscriptFile(s0, {
      filename: "transcript.md",
      byteLength: MAX_INTAKE_BYTES + 1,
      content: "",
    });
    expect(oversized.ok).toBe(false);
    if (oversized.ok) return;
    expect(oversized.errors[0]).toMatch(/256 KiB/);
    expect(oversized.session.transcript).toHaveLength(0);
  });
});
