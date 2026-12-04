import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const rules = readFileSync(fileURLToPath(new URL("../storage.rules", import.meta.url)), "utf8");

describe("Firebase Storage Story media rules", () => {
  it("limits public Story reads to explicitly public owner-tagged objects", () => {
    const block = rules.match(/match \/stories\/\{userId\}\/\{storyId\}\/\{fileName\} \{([\s\S]*?)\n {4}\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain("resource.metadata.ownerId == userId");
    expect(block).toContain("resource.metadata.storyId == storyId");
    expect(block).toContain("resource.metadata.visibility == 'public'");
    expect(block).toContain("allow delete: if isStoryOwner()");
  });

  it("requires owner-authenticated uploads and a strict media type/size limit", () => {
    const block = rules.match(/match \/stories\/\{userId\}\/\{storyId\}\/\{fileName\} \{([\s\S]*?)\n {4}\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain("request.auth.uid == userId");
    expect(block).toContain("request.resource.size <= 1024 * 1024");
    expect(block).toContain("image/(jpeg|png|webp|gif)|application/pdf");
  });
});
