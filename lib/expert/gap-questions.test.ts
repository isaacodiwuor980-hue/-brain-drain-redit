import { describe, expect, it } from "vitest";
import type { Brain, Node } from "../types";
import { gapQuestionsFor } from "./gap-questions";
import { stubInterviewer } from "./interviewer-port";

const brain = (root: string | null): Brain => ({
  id: "b",
  title: "t",
  category: "c",
  description: "d",
  created_at: 1,
  root_node_id: root,
});
const n = (p: Partial<Node> & Pick<Node, "id" | "node_type">): Node => ({ brain_id: "b", ...p });

describe("gapQuestionsFor", () => {
  it("asks about a missing branch using the expert's own wording", () => {
    const nodes = [n({ id: "q1", node_type: "question", question_text: "Is the patient stable?" })];
    const qs = gapQuestionsFor(brain("q1"), nodes);
    const branch = qs.find((q) => q.code === "missing-branch")!;
    expect(branch.question).toContain('"Is the patient stable?"');
    expect(branch.nodeId).toBe("q1");
  });

  it("asks for a root and outcomes on an empty brain", () => {
    const codes = gapQuestionsFor(brain(null), []).map((q) => q.code);
    expect(codes).toEqual(expect.arrayContaining(["no-root", "no-questions", "no-outcomes"]));
  });

  it("clips very long node text", () => {
    const nodes = [n({ id: "q1", node_type: "question", question_text: "x".repeat(500) })];
    const q = gapQuestionsFor(brain("q1"), nodes).find((g) => g.code === "missing-branch")!;
    expect(q.question.length).toBeLessThan(250);
  });

  it("returns no questions for a complete brain", () => {
    const nodes = [
      n({
        id: "q1",
        node_type: "question",
        question_text: "Urgent?",
        if_true_node_id: "o1",
        if_false_node_id: "o2",
      }),
      n({ id: "o1", node_type: "outcome", result_text: "Now" }),
      n({ id: "o2", node_type: "outcome", result_text: "Later" }),
    ];
    expect(gapQuestionsFor(brain("q1"), nodes)).toEqual([]);
  });
});

describe("stubInterviewer", () => {
  it("asks errors before warnings and is done with no gaps", async () => {
    const turn = await stubInterviewer.nextTurn({
      transcript: [],
      gaps: [
        { code: "unreachable", level: "warning", question: "warn first?" },
        { code: "no-root", level: "error", question: "error first?" },
      ],
    });
    expect(turn).toEqual({ kind: "ask", question: "error first?" });
    expect(await stubInterviewer.nextTurn({ transcript: [], gaps: [] })).toEqual({ kind: "done" });
  });
});
