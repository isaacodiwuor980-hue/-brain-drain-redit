import { describe, expect, it } from "vitest";
import { addSnippet, createDraftSession, expertUpsertNode, proposeNode } from "./draft-session";
import { suggestFromTranscript } from "./rule-based-interviewer";

const NOW = 1_700_000_000_000;

function sessionWith(...snippets: Array<{ id: string; speaker: "expert" | "interviewer" | "source"; text: string }>) {
  let s = createDraftSession("b", "o");
  for (const snippet of snippets) {
    const r = addSnippet(s, snippet, NOW);
    if (!r.ok) throw new Error(`unexpected rejection: ${r.reason}`);
    s = r.session;
  }
  return s;
}

describe("suggestFromTranscript", () => {
  it("turns expert questions into question proposals and statements into outcome proposals", () => {
    const s = sessionWith(
      { id: "e1", speaker: "expert", text: "Is the patient breathing on their own?" },
      { id: "e2", speaker: "expert", text: "If not, start the emergency protocol." },
      { id: "i1", speaker: "interviewer", text: "What do you check first?" },
    );
    const r = suggestFromTranscript(s, NOW);
    expect(r.proposed).toEqual(["sug-e1", "sug-e2"]);
    expect(r.alreadyCited).toEqual([]);
    expect(r.session.nodes["sug-e1"]).toMatchObject({ node_type: "question", status: "pending" });
    expect(r.session.nodes["sug-e1"]?.question_text).toBe("Is the patient breathing on their own?");
    expect(r.session.nodes["sug-e2"]).toMatchObject({ node_type: "outcome", status: "pending" });
    expect(r.session.nodes["sug-e2"]?.result_text).toBe("If not, start the emergency protocol.");
    // Interviewer speech is never knowledge — no proposal for it.
    expect(r.session.nodes["sug-i1"]).toBeUndefined();
    // Every proposal cites exactly its own snippet as evidence.
    expect(r.session.nodes["sug-e1"]?.evidenceSnippetIds).toEqual(["e1"]);
    expect(r.session.nodes["sug-e2"]?.evidenceSnippetIds).toEqual(["e2"]);
  });

  it("never proposes a snippet that is already cited by any node", () => {
    const seeded = sessionWith({ id: "e1", speaker: "expert", text: "Check urgency first." });
    const authored = expertUpsertNode(seeded, { id: "q1", node_type: "question", question_text: "Urgent?" }, NOW);
    if (!authored.ok) throw new Error("unexpected rejection");
    // Cite e1 manually by proposing a node with that evidence.
    const p = proposeNode(authored.session, { id: "tmp", node_type: "outcome", result_text: "x" }, ["e1"], NOW);
    if (!p.ok) throw new Error("unexpected rejection");
    const r = suggestFromTranscript(p.session, NOW + 1);
    expect(r.proposed).toEqual([]);
    expect(r.alreadyCited).toEqual(["e1"]);
  });

  it("never duplicates a ghost when pressed twice", () => {
    const s = sessionWith({ id: "e1", speaker: "expert", text: "Check urgency first." });
    const first = suggestFromTranscript(s, NOW);
    const second = suggestFromTranscript(first.session, NOW + 1);
    expect(second.proposed).toEqual([]); // already proposed, not a second node
    expect(second.alreadyCited).toEqual(["e1"]);
    expect(Object.keys(second.session.nodes)).toEqual(["sug-e1"]);
    expect(second.session.order).toEqual(["sug-e1"]);
  });

  it("clips very long sentences honestly with an ellipsis", () => {
    const s = sessionWith({ id: "e1", speaker: "expert", text: "a".repeat(400) });
    const r = suggestFromTranscript(s, NOW);
    expect(r.session.nodes["sug-e1"]?.result_text?.length).toBeLessThan(320);
    expect(r.session.nodes["sug-e1"]?.result_text?.endsWith("…")).toBe(true);
  });
});
