import { describe, expect, it } from "vitest";
import type { Node } from "../types";
import { MAX_CASES, MIN_CASES_FOR_CLAIM, replayCases, type ReplayCase } from "./replay-validation";

const node = (n: Partial<Node> & Pick<Node, "id" | "node_type">): Node => ({ brain_id: "b", ...n });
const NODES: Node[] = [
  node({
    id: "q1",
    node_type: "question",
    question_text: "Urgent?",
    if_true_node_id: "o1",
    if_false_node_id: "q2",
  }),
  node({
    id: "q2",
    node_type: "question",
    question_text: "Stable?",
    if_true_node_id: "o2",
    if_false_node_id: "o3",
  }),
  node({ id: "o1", node_type: "outcome", result_text: "Treat now" }),
  node({ id: "o2", node_type: "outcome", result_text: "Follow up" }),
  node({ id: "o3", node_type: "outcome", result_text: "Refer" }),
];
const BRAIN = { root_node_id: "q1" };

describe("replayCases", () => {
  it("scores matches, mismatches and incomplete cases", () => {
    const cases: ReplayCase[] = [
      { id: "c1", answers: { q1: true }, expectedOutcomeId: "o1" },
      { id: "c2", answers: { q1: false, q2: true }, expectedOutcomeId: "o2" },
      { id: "c3", answers: { q1: false, q2: false }, expectedOutcomeId: "o2" },
      { id: "c4", answers: { q1: false }, expectedOutcomeId: "o2" },
    ];
    const r = replayCases(BRAIN, NODES, cases);
    expect(r).toMatchObject({
      total: 4,
      matches: 2,
      mismatches: 1,
      incomplete: 1,
      invalid: 0,
      agreement: 0.5,
    });
    expect(r.results.map((x) => x.status)).toEqual(["match", "match", "mismatch", "incomplete"]);
    expect(r.results[2]).toMatchObject({ reachedOutcomeId: "o3" });
    expect(r.results[3]).toMatchObject({ stoppedAtNodeId: "q2" });
  });

  it("flags small samples as insufficient and large ones as sufficient", () => {
    const make = (n: number): ReplayCase[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `c${i}`,
        answers: { q1: true },
        expectedOutcomeId: "o1",
      }));
    expect(replayCases(BRAIN, NODES, make(MIN_CASES_FOR_CLAIM - 1)).sufficient).toBe(false);
    expect(replayCases(BRAIN, NODES, make(MIN_CASES_FOR_CLAIM)).sufficient).toBe(true);
  });

  it("returns null agreement for no cases and always carries the honesty note", () => {
    const r = replayCases(BRAIN, NODES, []);
    expect(r.agreement).toBeNull();
    expect(r.note).toMatch(/not a probability of truth/i);
  });

  it("detects cycles, unwired branches and broken links without looping", () => {
    const cyclic: Node[] = [
      node({ id: "a", node_type: "question", if_true_node_id: "b", if_false_node_id: "b" }),
      node({ id: "b", node_type: "question", if_true_node_id: "a", if_false_node_id: "a" }),
    ];
    const cyc = replayCases({ root_node_id: "a" }, cyclic, [
      { id: "c", answers: { a: true, b: true }, expectedOutcomeId: "x" },
    ]);
    expect(cyc.results[0]).toMatchObject({ status: "invalid", reason: "cycle" });

    const unwired: Node[] = [
      node({ id: "a", node_type: "question", if_true_node_id: null, if_false_node_id: null }),
    ];
    expect(
      replayCases({ root_node_id: "a" }, unwired, [
        { id: "c", answers: { a: true }, expectedOutcomeId: "x" },
      ]).results[0],
    ).toMatchObject({ status: "invalid", reason: "unwired branch" });

    const broken: Node[] = [
      node({ id: "a", node_type: "question", if_true_node_id: "gone", if_false_node_id: null }),
    ];
    expect(
      replayCases({ root_node_id: "a" }, broken, [
        { id: "c", answers: { a: true }, expectedOutcomeId: "x" },
      ]).results[0],
    ).toMatchObject({ status: "invalid", reason: "broken link" });
  });

  it("marks every case invalid for a brain with no nodes", () => {
    expect(
      replayCases({ root_node_id: null }, [], [{ id: "c", answers: {}, expectedOutcomeId: "x" }])
        .results[0],
    ).toMatchObject({ status: "invalid", reason: "no root" });
  });

  it("never substitutes a fallback root — a broken declared root invalidates every case", () => {
    // resolveRootId's UI fallback would start from the first question; honest
    // replay refuses to measure a brain that is not the one it claims to be.
    const cases: ReplayCase[] = [{ id: "c1", answers: { q1: true }, expectedOutcomeId: "o1" }];
    const broken = replayCases({ root_node_id: "gone" }, NODES, cases);
    expect(broken.results[0]).toMatchObject({ status: "invalid", reason: "no root" });
    const undeclared = replayCases({ root_node_id: null }, NODES, cases);
    expect(undeclared.results[0]).toMatchObject({ status: "invalid", reason: "no root" });
    expect(undeclared.agreement).toBe(0);
  });

  it("rejects duplicate case ids and oversized batches", () => {
    const dup: ReplayCase[] = [
      { id: "c", answers: {}, expectedOutcomeId: "o1" },
      { id: "c", answers: {}, expectedOutcomeId: "o1" },
    ];
    expect(() => replayCases(BRAIN, NODES, dup)).toThrow(RangeError);
    const big = Array.from({ length: MAX_CASES + 1 }, (_, i) => ({
      id: `c${i}`,
      answers: {},
      expectedOutcomeId: "o1",
    }));
    expect(() => replayCases(BRAIN, NODES, big)).toThrow(RangeError);
  });
});
