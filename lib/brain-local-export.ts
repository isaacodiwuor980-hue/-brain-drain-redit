import { idb } from "./db";
import type { Brain, Node } from "./types";
import { mainBranchNodes } from "./brain-main-nodes";

/** Exports only local brain data owned by the active account; never a backup. */
export async function collectLocalBrainExport(brainId: string | undefined, ownerId: string) {
  if (!ownerId) throw new Error("Sign in or continue as a guest before exporting local brains.");
  const { brains, nodes } = await idb.readBrainExportSnapshot<Brain, Node>(ownerId, brainId);
  return {
    brains,
    nodes: brains.flatMap((brain) => mainBranchNodes(brain, nodes)),
    notice: "This export contains only local brains owned by the active account on this browser. It excludes cloud data, unowned legacy records and other local stores. It is not a complete backup.",
  };
}
