import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const rules = readFileSync(fileURLToPath(new URL("../../firestore.rules", import.meta.url)), "utf8");

describe("Firestore private weighted agreement rules", () => {
  it("allows only the owner to get a post position and denies list/update", () => {
    const block = rules.match(/match \/reactions\/\{userId\} \{([\s\S]*?)\n {6}\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toContain("request.auth.uid == userId");
    expect(block).toContain("allow list: if false;");
    expect(block).toContain("allow update: if false;");
    expect(block).toContain("request.resource.data.targetType == 'post'");
    expect(block).toContain("request.resource.data.tier == 'life' && request.resource.data.weight == 4");
  });

  it("enforces owner-only comment positions with the same weighted tiers", () => {
    const blocks = rules.match(/match \/reactions\/\{userId\} \{([\s\S]*?)\n {6}\}/g) ?? [];
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    expect(blocks[1]).toContain("request.resource.data.targetType == 'comment'");
    expect(blocks[1]).toContain("allow list: if false;");
    expect(blocks[1]).toContain("allow update: if false;");
    expect(blocks[1]).toContain("request.resource.data.tier == 'mouth' && request.resource.data.weight == 1");
  });
});
