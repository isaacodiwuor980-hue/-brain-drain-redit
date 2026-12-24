export type PostVoteDirection = "upvote" | "downvote";

export type PostVoteAvailability = Readonly<{
  offline: boolean;
  checking: boolean;
  available: boolean;
  requiresAuthentication: boolean;
  configured: boolean;
  serviceError: boolean;
}>;

/** Accessible action copy that distinguishes why voting cannot be started. */
export function postVoteActionCopy(
  direction: PostVoteDirection,
  availability: PostVoteAvailability,
): { label: string; title?: string } {
  const action = direction === "upvote" ? "Upvote" : "Downvote";

  if (availability.offline) {
    return { label: `${action} requires internet`, title: "Connect to vote" };
  }
  if (availability.requiresAuthentication) {
    return { label: `${action} requires sign in`, title: "Sign in to vote" };
  }
  if (availability.checking) {
    return { label: "Checking vote availability", title: "Checking your current vote" };
  }
  if (!availability.configured) {
    return {
      label: `${action} unavailable in this deployment`,
      title: "Voting is not enabled here",
    };
  }
  if (availability.serviceError) {
    return { label: "Voting service temporarily unavailable", title: "Try again later" };
  }
  if (!availability.available) {
    return { label: "Voting temporarily unavailable", title: "Try again later" };
  }
  return { label: action };
}
