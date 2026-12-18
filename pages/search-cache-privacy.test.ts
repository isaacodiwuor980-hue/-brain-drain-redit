import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("unverified search cache containment", () => {
  it("does not load shared post or brain stores directly, and searches only the account's own records", () => {
    const page = readFileSync(new URL("./SearchPage.tsx", import.meta.url), "utf8");
    // F1: the page must never read the stores directly.
    expect(page).not.toMatch(/idb\.getAll<Brain>\("brains"\)/);
    expect(page).not.toMatch(/idb\.getAll<Post>\("posts"\)/);
    expect(page).not.toMatch(/setBrains\(allBrains/);
    expect(page).not.toMatch(/setPosts\(allPosts/);
    // It may still not touch the db module at all — the owner-scoped reader
    // in lib/local-search.ts is the only read path.
    expect(page).not.toMatch(/from ["']@\/lib\/db["']/);
    expect(page).toContain("loadLocalSearchRecords");
    // Shared/unverified content stays explicitly unavailable.
    expect(page).toContain("Brain and post search is temporarily unavailable");
  });

  it("keeps the local search reader owner-filtered and read-only", () => {
    const reader = readFileSync(new URL("../lib/local-search.ts", import.meta.url), "utf8");
    // Ownership is the same `localOwnerId === ownerId` rule the Library uses.
    expect(reader).toContain("brain.localOwnerId === ownerId");
    expect(reader).toContain("post.localOwnerId === ownerId");
    // Read-only: the reader calls getAllStrict and never a write method.
    expect(reader).toContain("getAllStrict");
    expect(reader).not.toMatch(/idb\.(put|putStrict|putAll|putAllStrict|delete|deleteStrict|deleteAll|clear|clearAll|clearAllStrict|clearOwnedLocalData)\s*\(/);
  });
});
