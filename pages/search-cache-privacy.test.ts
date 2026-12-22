import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("owner-scoped local search privacy", () => {
  it("does not load shared stores directly and searches through the owner-scoped reader", () => {
    const page = readFileSync(new URL("./SearchPage.tsx", import.meta.url), "utf8");
    expect(page).not.toMatch(/idb\\.getAll<Brain>\\("brains"\\)/);
    expect(page).not.toMatch(/idb\\.getAll<Post>\\("posts"\\)/);
    expect(page).not.toMatch(/setBrains\\(allBrains/);
    expect(page).not.toMatch(/setPosts\\(allPosts/);
    expect(page).not.toMatch(/from ["']@\\/lib\\/db["']/);
    expect(page).toContain("loadLocalSearchRecords");
    expect(page).toContain("Brains and posts are searched on this device");
  });

  it("keeps the local reader owner-filtered and read-only", () => {
    const reader = readFileSync(new URL("../lib/local-search.ts", import.meta.url), "utf8");
    expect(reader).toContain("brain.localOwnerId === ownerId");
    expect(reader).toContain("post.localOwnerId === ownerId");
    expect(reader).toContain("getAllStrict");
    expect(reader).not.toMatch(/idb\\.(put|putStrict|putAll|putAllStrict|delete|deleteStrict|deleteAll|clear|clearAll|clearAllStrict|clearOwnedLocalData)\\s*\\(/);
  });
});
