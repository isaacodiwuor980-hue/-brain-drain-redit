/**
 * cold-start-content.ts — first-run guidance for a brand-new account.
 *
 * The feed is never seeded with invented posts: this module now only carries the
 * "join a few Circles" banner state. It previously also exported twelve starter
 * posts with invented authors, upvote totals and comment counts, which were dead
 * data after auto-seeding was removed.
 */

const BANNER_DISMISSAL_KEY = "brain-drain-cold-start-banner-dismissed";

/** Show the cold-start banner until the user has joined three Circles or dismissed it. */
export function shouldShowColdStartBanner(joinedCircleCount: number): boolean {
  if (joinedCircleCount >= 3) return false;
  try {
    return localStorage.getItem(BANNER_DISMISSAL_KEY) !== "1";
  } catch {
    return true;
  }
}

export function dismissColdStartBanner(): void {
  try {
    localStorage.setItem(BANNER_DISMISSAL_KEY, "1");
  } catch {
    // Ignore storage failures (private mode).
  }
}
