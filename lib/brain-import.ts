/**
 * Brain import validation (deep-debug 2026-12-18).
 *
 * ImportModal previously accepted any JSON where `brains` and `nodes` were
 * merely truthy — `{"brains":[5],"nodes":{}}` passed and produced broken
 * records in IndexedDB. This module validates the portable export shape
 * before anything is written, with precise rejection reasons.
 */
import type { Brain, Node } from "./types";

export interface BrainImportFile {
  brains: Brain[];
  nodes: Node[];
}

export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_BRAINS = 500;
export const MAX_IMPORT_NODES = 50_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string";

/**
 * Validate a parsed import payload. Returns the typed data or throws with a
 * message precise enough to show the user verbatim.
 */
export function validateBrainImport(json: unknown): BrainImportFile {
  if (!isRecord(json)) throw new Error("The file must contain a JSON object.");
  const { brains, nodes } = json as { brains?: unknown; nodes?: unknown };
  if (!Array.isArray(brains) || !Array.isArray(nodes)) {
    throw new Error("The file must contain `brains` and `nodes` arrays.");
  }
  if (brains.length > MAX_IMPORT_BRAINS) {
    throw new Error(`Too many Brains in one file (limit ${MAX_IMPORT_BRAINS}).`);
  }
  if (nodes.length > MAX_IMPORT_NODES) {
    throw new Error(`Too many nodes in one file (limit ${MAX_IMPORT_NODES}).`);
  }
  const brainIds = new Set<string>();
  brains.forEach((brain, index) => {
    if (!isRecord(brain)) throw new Error(`Brain #${index + 1} is not an object.`);
    if (!isString(brain.id) || !brain.id.trim()) throw new Error(`Brain #${index + 1} has no id.`);
    if (brainIds.has(brain.id)) throw new Error(`Brain "${brain.id}" appears more than once.`);
    brainIds.add(brain.id);
    if (!isString(brain.title)) throw new Error(`Brain "${brain.id}" has no title.`);
    if (brain.root_node_id != null && !isString(brain.root_node_id)) {
      throw new Error(`Brain "${brain.id}" has an invalid root node pointer.`);
    }
  });

  const nodeIds = new Set<string>();
  const nodeIdsByBrain = new Map<string, Set<string>>();
  nodes.forEach((node, index) => {
    if (!isRecord(node)) throw new Error(`Node #${index + 1} is not an object.`);
    if (!isString(node.id) || !node.id.trim()) throw new Error(`Node #${index + 1} has no id.`);
    if (nodeIds.has(node.id)) throw new Error(`Node "${node.id}" appears more than once.`);
    if (!isString(node.brain_id) || !node.brain_id.trim()) {
      throw new Error(`Node "${node.id}" is not attached to a Brain.`);
    }
    if (!brainIds.has(node.brain_id)) {
      throw new Error(`Node "${node.id}" refers to missing Brain "${node.brain_id}".`);
    }
    if (node.node_type !== "question" && node.node_type !== "outcome") {
      throw new Error(`Node "${node.id}" has an unknown type.`);
    }
    nodeIds.add(node.id);
    const ids = nodeIdsByBrain.get(node.brain_id) ?? new Set<string>();
    ids.add(node.id);
    nodeIdsByBrain.set(node.brain_id, ids);
  });

  // A portable Brain must be self-contained. Otherwise a successful save can
  // leave runtime edges pointing at nodes that were never imported.
  for (const brain of brains as Brain[]) {
    const ids = nodeIdsByBrain.get(brain.id) ?? new Set<string>();
    if (brain.root_node_id != null && !ids.has(brain.root_node_id)) {
      throw new Error(`Brain "${brain.id}" has a root pointer to a missing node.`);
    }
    for (const node of nodes as Node[]) {
      if (node.brain_id !== brain.id) continue;
      for (const pointer of [node.if_true_node_id, node.if_false_node_id]) {
        if (pointer == null) continue;
        if (!isString(pointer) || !ids.has(pointer)) {
          throw new Error(`Node "${node.id}" has an edge pointer to a missing node.`);
        }
      }
    }
  }
  return { brains: brains as Brain[], nodes: nodes as Node[] };
}

export function assertImportFileSize(bytes: number): void {
  if (bytes > MAX_IMPORT_FILE_BYTES) {
    throw new Error("That file is too large to import safely.");
  }
}
