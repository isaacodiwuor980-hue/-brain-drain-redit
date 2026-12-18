/**
 * Replay validation: run a finished brain against real past cases the expert
 * decided themselves and report how often the brain reaches the same outcome.
 *
 * This is the honest measure of how faithfully a brain captures an expert's
 * decisions. It is agreement on THESE cases only — not a probability of
 * truth, not a calibrated accuracy, and not proof of expertise (AGENTS.md §1).
 */
import type { Brain, Node } from "../types";

export const MAX_CASES = 500;
/** Below this many cases the summary is flagged as too small to rely on. */
export const MIN_CASES_FOR_CLAIM = 10;

export interface ReplayCase {
  id: string;
  /** The expert's real answers, keyed by question node id (true = YES). */
  answers: Record<string, boolean>;
  /** The outcome the expert actually chose for this case. */
  expectedOutcomeId: string;
}

export type ReplayStatus = "match" | "mismatch" | "incomplete" | "invalid";

export interface ReplayCaseResult {
  caseId: string;
  status: ReplayStatus;
  reachedOutcomeId: string | null;
  expectedOutcomeId: string;
  stoppedAtNodeId?: string;
  reason?: string;
}

export interface ReplaySummary {
  total: number;
  matches: number;
  mismatches: number;
  incomplete: number;
  invalid: number;
  /** matches / total, or null when there are no cases. Incomplete counts as not matching. */
  agreement: number | null;
  sufficient: boolean;
  results: ReplayCaseResult[];
  note: string;
}

const NOTE = "Agreement on these cases only. Not a probability of truth or proof of expertise.";

export function replayCases(
  brain: Pick<Brain, "root_node_id">,
  nodes: Node[],
  cases: ReplayCase[],
): ReplaySummary {
  if (!Array.isArray(cases) || cases.length > MAX_CASES) {
    throw new RangeError("Invalid or too many replay cases");
  }
  const seen = new Set<string>();
  for (const c of cases) {
    if (!c || typeof c.id !== "string" || c.id.length === 0 || seen.has(c.id)) {
      throw new RangeError("Replay cases need unique non-empty ids");
    }
    seen.add(c.id);
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Strict root: replay measures THE brain the expert validated. A missing or
  // broken declared root invalidates every case instead of silently
  // substituting another starting point (reasoning-view's fallback is a UI
  // convenience, not an honest measurement default).
  const rootId = brain.root_node_id && byId.has(brain.root_node_id) ? brain.root_node_id : null;
  const results: ReplayCaseResult[] = cases.map((c) => walk(c, byId, rootId, nodes.length));

  const count = (s: ReplayStatus) => results.filter((r) => r.status === s).length;
  const matches = count("match");
  return {
    total: results.length,
    matches,
    mismatches: count("mismatch"),
    incomplete: count("incomplete"),
    invalid: count("invalid"),
    agreement: results.length === 0 ? null : matches / results.length,
    sufficient: results.length >= MIN_CASES_FOR_CLAIM,
    results,
    note: NOTE,
  };
}

function walk(
  c: ReplayCase,
  byId: Map<string, Node>,
  rootId: string | null,
  nodeCount: number,
): ReplayCaseResult {
  const base = { caseId: c.id, expectedOutcomeId: c.expectedOutcomeId };
  if (!rootId) return { ...base, status: "invalid", reachedOutcomeId: null, reason: "no root" };
  const visited = new Set<string>();
  let current = byId.get(rootId);
  for (let step = 0; step <= nodeCount; step++) {
    if (!current)
      return { ...base, status: "invalid", reachedOutcomeId: null, reason: "broken link" };
    if (visited.has(current.id)) {
      return {
        ...base,
        status: "invalid",
        reachedOutcomeId: null,
        stoppedAtNodeId: current.id,
        reason: "cycle",
      };
    }
    visited.add(current.id);
    if (current.node_type === "outcome") {
      const matched = current.id === c.expectedOutcomeId;
      return {
        ...base,
        status: matched ? "match" : "mismatch",
        reachedOutcomeId: current.id,
      };
    }
    const answer = c.answers?.[current.id];
    if (typeof answer !== "boolean") {
      return {
        ...base,
        status: "incomplete",
        reachedOutcomeId: null,
        stoppedAtNodeId: current.id,
        reason: "no recorded answer",
      };
    }
    const nextId = answer ? current.if_true_node_id : current.if_false_node_id;
    if (!nextId) {
      return {
        ...base,
        status: "invalid",
        reachedOutcomeId: null,
        stoppedAtNodeId: current.id,
        reason: "unwired branch",
      };
    }
    current = byId.get(nextId);
  }
  return { ...base, status: "invalid", reachedOutcomeId: null, reason: "path too long" };
}
