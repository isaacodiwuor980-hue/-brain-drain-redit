import { idb } from "./db";

export type BrainDeletionResult = { cloud: "paused" };

/** Local deletion requires an explicit match to the active account owner. */
export async function deleteBrainData(brainId: string, ownerId: string): Promise<BrainDeletionResult> {
  if (!ownerId) throw new Error("Sign in or continue as a guest before deleting a brain.");
  await idb.deleteBrainWithNodes(brainId, ownerId);
  return { cloud: "paused" };
}
