import type { BrainData } from "./types";

/** The same content under fresh Brain and node IDs, with links remapped. */
export function asImportedCopy({ brain, nodes }: BrainData): BrainData {
  const brainId = crypto.randomUUID();
  const ids = new Map(nodes.map((node) => [node.id, crypto.randomUUID()]));
  const remap = (id: string | null | undefined) => (id ? (ids.get(id) ?? id) : id);
  return {
    brain: {
      ...brain,
      id: brainId,
      title: `${brain.title} (imported copy)`,
      root_node_id: remap(brain.root_node_id) ?? undefined,
      releaseImmutability: false,
      releasedFingerprint: undefined,
      cloudRevision: undefined,
    },
    nodes: nodes.map((node) => ({
      ...node,
      id: ids.get(node.id)!,
      brain_id: brainId,
      if_true_node_id: remap(node.if_true_node_id),
      if_false_node_id: remap(node.if_false_node_id),
    })),
  };
}
