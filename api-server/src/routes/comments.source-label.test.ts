import { describe, expect, it } from "vitest";
import { commentSourceLabel } from "../../../lib/comment-source-label";
import { readFileSync } from "node:fs";

describe("comment source labels on read", () => {
  const route = readFileSync(new URL("./comments.ts", import.meta.url), "utf8");
  it("reads votes only when the release gate is on", () => {
    expect(route).toContain("COMMENT_SOURCE_VOTE_RELEASE_APPROVED\n        ? await sourceSummaries(");
  });
  it("labels only on a clear majority", () => {
    expect(commentSourceLabel(3, 0)).toBe("house");
    expect(commentSourceLabel(3, 2)).toBe("unclassified");
  });
});
