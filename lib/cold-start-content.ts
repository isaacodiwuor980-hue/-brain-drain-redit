/**
 * cold-start-content.ts — dismissal state for the cold-start banner.
 *
 * The original Phase 5 module also exported a `COLD_START_POSTS` array of
 * fabricated starter posts. Nothing ever seeded it (the home feed's
 * `home-feed-no-auto-seed.test.ts` pins that the feed must not auto-seed),
 * so the array was dead code (F13) and has been removed. Only the banner
 * helpers below are live, consumed by `pages/HomeFeed.tsx`.
 */

import { safeStorage } from "./safe-storage";

const BANNER_DISMISSAL_KEY = "brain-drain-cold-start-banner-dismissed";

/** Show the cold-start banner until the user has joined three Circles or dismissed it. */
export function shouldShowColdStartBanner(joinedCircleCount: number): boolean {
  if (joinedCircleCount >= 3) return false;
  return safeStorage.getItem(BANNER_DISMISSAL_KEY) !== "1";
}

export function dismissColdStartBanner(): void {
  safeStorage.setItem(BANNER_DISMISSAL_KEY, "1");
}
