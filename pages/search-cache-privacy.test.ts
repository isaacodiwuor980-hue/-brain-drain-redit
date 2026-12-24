import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("owner-scoped local search privacy", () => {
  it("does not load shared stores directly and searches through the owner-scoped reader", () => {
    const page = readFileSync(new URL("./SearchPage.tsx", import.meta.url), "utf8");
    expect(page).not.toContain("idb.getAll");
    expect(page).not.toContain("setBrains(allBrains");
    expect(page).not.toContain("setPosts(allPosts");
    expect(page).not.toContain('@/lib/db');
    expect(page).toContain("loadLocalSearchRecords");
    expect(page).toContain("Brains and posts are searched on this device");
  });

  it("keeps the local reader owner-filtered and read-only", () => {
    const reader = readFileSync(new URL("../lib/local-search.ts", import.meta.url), "utf8");
    expect(reader).toContain("brain.localOwnerId === ownerId");
    expect(reader).toContain("post.localOwnerId === ownerId");
    expect(reader).toContain("getAllStrict");
    expect(reader).not.toContain("idb.put");
    expect(reader).not.toContain("idb.delete");
    expect(reader).not.toContain("idb.clear");
  });
});
