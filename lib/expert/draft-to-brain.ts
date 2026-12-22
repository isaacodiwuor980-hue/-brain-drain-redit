/**
 * Converts the CONFIRMED part of a draft session into the existing Brain/Node
 * shapes and runs the existing validator. Pending (ghost) and rejected nodes
 * are never included, and links to them are cleared and reported rather than
 * silently kept. Provenance is returned as a sidecar map.
 */
import type { Brain, Node } from "../types";
import { summarizeIssues, validateBrain, type BrainIssue } from "../brain-validator";
import type { DraftSession, JudgmentNote } from "./draft-session";

export interface BrainMeta {
  id: string;
  title: string;
  category: string;
  description: string;
  created_at: number;
  brain_type?: Brain["brain_type"];
}

export interface NodeProvenance {
  origin: "expert" | "ai_draft";
  expertTouched: boolean;
  evidenceSnippetIds: string[];
  judgment?: JudgmentNote;
}

export interface DroppedLink {
  fromNodeId: string;
  branch: "yes" | "no";
  targetNodeId: string;
}

export interface DraftBuildResult {
  brain: Brain;
  nodes: Node[];
  provenance: Record<string, NodeProvenance>;
  droppedLinks: DroppedLink[];
  pendingCount: number;
  issues: BrainIssue[];
  summary: { errors: number; warnings: number; ready: boolean };
}

export function buildBrainFromDraft(session: DraftSession, meta: BrainMeta): DraftBuildResult {
  const all = session.order.map((id) => session.nodes[id]).filter(Boolean);
  const confirmed = all.filter((n) => n.status === "confirmed");
  const confirmedIds = new Set(confirmed.map((n) => n.id));
  const pendingCount = all.filter((n) => n.status === "pending").length;

  const droppedLinks: DroppedLink[] = [];
  const provenance: Record<string, NodeProvenance> = {};

  const nodes: Node[] = confirmed.map((d) => {
    provenance[d.id] = {
      origin: d.origin,
      expertTouched: d.expertTouched,
      evidenceSnippetIds: [...d.evidenceSnippetIds],
      ...(d.judgment ? { judgment: d.judgment } : {}),
    };
    const base: Node = {
      id: d.id,
      brain_id: meta.id,
      node_type: d.node_type,
      localOwnerId: session.ownerId,
    };
    if (d.node_type === "outcome") {
      if (d.result_text !== undefined) base.result_text = d.result_text;
      if (d.next_steps !== undefined) base.next_steps = d.next_steps;
      return base;
    }
    if (d.question_text !== undefined) base.question_text = d.question_text;
    const link = (target: string | null | undefined, branch: "yes" | "no") => {
      if (!target) return null;
      if (confirmedIds.has(target)) return target;
      droppedLinks.push({ fromNodeId: d.id, branch, targetNodeId: target });
      return null;
    };
    base.if_true_node_id = link(d.if_true_node_id, "yes");
    base.if_false_node_id = link(d.if_false_node_id, "no");
    return base;
  });

  const rootNodeId =
    session.rootNodeId && confirmedIds.has(session.rootNodeId) ? session.rootNodeId : null;

  const brain: Brain = {
    id: meta.id,
    title: meta.title,
    category: meta.category,
    description: meta.description,
    created_at: meta.created_at,
    root_node_id: rootNodeId,
    localOwnerId: session.ownerId,
    ...(meta.brain_type ? { brain_type: meta.brain_type } : {}),
  };

  const issues = validateBrain(brain, nodes);
  const base = summarizeIssues(issues);
  return {
    brain,
    nodes,
    provenance,
    droppedLinks,
    pendingCount,
    issues,
    // Not ready while any AI proposal is still waiting for the expert.
    summary: { ...base, ready: base.ready && pendingCount === 0 },
  };
}
