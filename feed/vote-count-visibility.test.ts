import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("feed vote control markup", () => {
  it("does not render post upvote or downvote counts", () => {
    const source = readFileSync(new URL("./PostCard.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/\{getPost(?:Upvote|Downvote)Count\(post\)\}/);
  });
  it("does not render comment net or classification vote totals", () => {
    const source = readFileSync(new URL("./CommentThread.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("{(node.upvotes ?? 0) - (node.downvotes ?? 0)}");
    expect(source).not.toContain("{node.houseVotes}");
    expect(source).not.toContain("{node.mouthVotes}");
    expect(source).toContain('useState<SortMode>("newest")');
    expect(source).toContain('setSortMode("newest")');
    expect(source).toContain('setSortMode("qa")');
    // Aggregate counts are private, so unsupported score/controversy sorting
    // must not appear until a reviewed, privacy-safe aggregate is available.
    for (const mode of ["gravity", "top", "controversial"]) {
      expect(source).not.toContain(`setSortMode("${mode}")`);
    }
  });
});
