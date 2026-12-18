import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("HomeFeed failure presentation", () => {
  it("does not show the cold-start discovery banner when the shared feed failed", () => {
    const source = readFileSync(new URL("../pages/HomeFeed.tsx", import.meta.url), "utf8");
    expect(source).toContain("{showColdStartBanner && !feedFailed && (");
  });

  it("does not present a server read failure as the genuine empty-feed CTA", () => {
    const source = readFileSync(new URL("../pages/HomeFeed.tsx", import.meta.url), "utf8");
    const unavailableBranch = source.indexOf('homeFeedEmptyState === "server-unavailable"');
    const genuineEmptyCopy = source.indexOf("Your Knowledge Feed Awaits");
    expect(unavailableBranch).toBeGreaterThanOrEqual(0);
    expect(genuineEmptyCopy).toBeGreaterThan(unavailableBranch);
    expect(source).toContain("This does not mean your feed is empty.");
    expect(source).toContain("Use Retry above to check again.");
  });
});
