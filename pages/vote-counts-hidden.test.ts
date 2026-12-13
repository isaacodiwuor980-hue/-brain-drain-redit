import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("search and Circles surfaces", () => {
  it("do not render raw vote totals on search or Circles pages", () => {
    for (const filename of ["SearchPage.tsx", "CommunityPage.tsx"]) {
      const source = readFileSync(new URL(`./${filename}`, import.meta.url), "utf8");
      expect(source).not.toMatch(/\{getPost(?:Upvote|Downvote)Count\(post\)\}/);
    }
  });
});
