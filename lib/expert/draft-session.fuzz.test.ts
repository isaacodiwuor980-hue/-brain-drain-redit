/**
 * Deterministic fuzz test for the draft session (seeded PRNG — reproducible).
 *
 * Drives 500 random valid-ish operations and asserts the session invariants
 * after EVERY mutation:
 *  - pending nodes are always ai_draft, never expert-touched;
 *  - expert-touched nodes are never pending (edit/confirm/reject lock);
 *  - every ai_draft node cites evidence that exists in the transcript;
 *  - undo/redo stacks stay within MAX_HISTORY;
 *  - undo then redo reproduces the exact previous state (JSON equality).
 *
 * A failure prints the seed and op index so the exact sequence can be
 * reproduced.
 */
import { describe, expect, it } from "vitest";
import {
  addSnippet,
  confirmNode,
  createDraftSession,
  expertUpsertNode,
  MAX_HISTORY,
  MAX_NODES,
  proposeNode,
  redo,
  rejectNode,
  setRoot,
  undo,
  type DraftSession,
  type NodeInput,
} from "./draft-session";

/** mulberry32 — tiny seeded PRNG so failures are reproducible. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const question = (id: string): NodeInput => ({
  id,
  node_type: "question",
  question_text: `Fuzz question ${id}?`,
});
const outcome = (id: string): NodeInput => ({
  id,
  node_type: "outcome",
  result_text: `Fuzz outcome ${id}`,
});

function checkInvariants(s: DraftSession, seed: number, opIndex: number, op: string): void {
  const at = `seed=${seed} op#${opIndex} (${op})`;
  const transcriptIds = new Set(s.transcript.map((t) => t.id));
  for (const node of Object.values(s.nodes)) {
    const nodeAt = `${at} node=${node.id}`;
    if (node.status === "pending") {
      expect(node.origin, nodeAt).toBe("ai_draft");
      expect(node.expertTouched, nodeAt).toBe(false);
    }
    if (node.expertTouched) {
      expect(node.status === "pending", nodeAt).toBe(false);
    }
    if (node.origin === "ai_draft") {
      expect(node.evidenceSnippetIds.length > 0, nodeAt).toBe(true);
      for (const e of node.evidenceSnippetIds) {
        expect(transcriptIds.has(e), `${nodeAt} cites missing evidence ${e}`).toBe(true);
      }
    }
  }
  expect(s.undoStack.length <= MAX_HISTORY, `${at} undo stack`).toBe(true);
  expect(s.redoStack.length <= MAX_HISTORY, `${at} redo stack`).toBe(true);
  expect(s.order.length <= MAX_NODES).toBe(true);
  // Root, when set, must exist and must not be rejected.
  if (s.rootNodeId) {
    const root = s.nodes[s.rootNodeId];
    expect(root, `${at} root exists`).toBeDefined();
    expect(root.status === "rejected", `${at} root not rejected`).toBe(false);
  }
  // Every node id in `order` exists; every node appears exactly once.
  expect(new Set(s.order).size, `${at} order unique`).toBe(s.order.length);
  for (const id of s.order) {
    expect(s.nodes[id], `${at} order entry exists`).toBeDefined();
  }
}

describe("draft-session deterministic fuzz", () => {
  it("survives 500 mixed operations with all invariants intact", () => {
    const seed = 20261217;
    const rand = prng(seed);
    const pick = <T,>(list: T[]): T => list[Math.floor(rand() * list.length)];
    let s = createDraftSession("fuzz", "owner");
    let clock = 1_700_000_000_000;

    const snippetIds = (): string[] => s.transcript.map((t) => t.id);
    const nodeIds = (): string[] => s.order;
    for (let i = 0; i < 500; i++) {
      const ops: Array<() => string> = [
        // add a transcript snippet
        () => {
          const r = addSnippet(s, { id: `t${i}`, speaker: "expert", text: `expert line ${i}` }, clock++);
          if (r.ok) s = r.session;
          return "add_snippet";
        },
        // propose a node citing one or two existing snippets
        () => {
          const ids = snippetIds();
          if (ids.length === 0) return "skip";
          const evidence = [pick(ids)];
          if (rand() < 0.3 && ids.length > 1) evidence.push(pick(ids));
          const input = rand() < 0.5 ? question(`n${i}`) : outcome(`n${i}`);
          const r = proposeNode(s, input, evidence, clock++);
          if (r.ok) s = r.session;
          return "propose";
        },
        // expert upsert (new node or edit over an existing one)
        () => {
          const ids = nodeIds();
          const input = ids.length > 0 && rand() < 0.5 ? expertShape(pick(ids)) : question(`x${i}`);
          const r = expertUpsertNode(s, input, clock++);
          if (r.ok) s = r.session;
          return "upsert";
        },
        // confirm a random node
        () => {
          const ids = nodeIds();
          if (ids.length === 0) return "skip";
          const r = confirmNode(s, pick(ids), clock++);
          if (r.ok) s = r.session;
          return "confirm";
        },
        // reject a random node
        () => {
          const ids = nodeIds();
          if (ids.length === 0) return "skip";
          const r = rejectNode(s, pick(ids), clock++);
          if (r.ok) s = r.session;
          return "reject";
        },
        // set a random node as root
        () => {
          const ids = nodeIds();
          if (ids.length === 0) return "skip";
          const r = setRoot(s, pick(ids), clock++);
          if (r.ok) s = r.session;
          return "set_root";
        },
        // undo — with redo round-trip equality. The AUDIT LOG deliberately
        // records undo/redo actions (plan invariant 4), so the comparison
        // covers content state only: nodes, order, root, transcript, stacks.
        () => {
          const content = (x: DraftSession): string =>
            JSON.stringify({
              nodes: x.nodes,
              order: x.order,
              rootNodeId: x.rootNodeId,
              transcript: x.transcript,
              undoStack: x.undoStack,
              redoStack: x.redoStack,
            });
          const before = content(s);
          const r = undo(s, clock++);
          if (r.ok) {
            s = r.session;
            const back = redo(s, clock++);
            expect(back.ok, `seed=${seed} op#${i} redo after undo`).toBe(true);
            if (back.ok) {
              expect(content(back.session), `seed=${seed} op#${i} undo/redo round-trip`).toBe(before);
              // Leave the undone state in place (do not keep the redo).
              const undoneAgain = undo(back.session, clock++);
              if (undoneAgain.ok) s = undoneAgain.session;
            }
          }
          return "undo";
        },
        // redo a previously undone change
        () => {
          const r = redo(s, clock++);
          if (r.ok) s = r.session;
          return "redo";
        },
      ];
      const op = ops[Math.floor(rand() * ops.length)];
      const name = op();
      if (name !== "skip") checkInvariants(s, seed, i, name);
    }
  });
});

function expertShape(id: string): NodeInput {
  return id.startsWith("n") ? question(id) : outcome(id);
}
