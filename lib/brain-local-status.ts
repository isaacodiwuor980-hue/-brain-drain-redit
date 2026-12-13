export type LocalBrainRepoStatus = "private" | "public_repo" | "archived" | string | null | undefined;

/** Display-only label for repo_status stored in this browser's local Brain record. */
export function getLocalBrainStatusLabel(status: LocalBrainRepoStatus): string {
  if (status === "public_repo") return "Share marker (local)";
  if (status === "archived") return "Archived marker (local)";
  return "Private (local)";
}

export function getLocalBrainStatusChangeCopy(brainTitle: string, shareMarked: boolean) {
  return {
    title: "Local share marker updated",
    description: shareMarked
      ? `${brainTitle} is marked for sharing in this browser only. It was not uploaded or made publicly discoverable. Use Share Link to create a portable import link.`
      : `${brainTitle} is marked private in this browser. This does not revoke portable links or remove any separate server copy.`,
  };
}
