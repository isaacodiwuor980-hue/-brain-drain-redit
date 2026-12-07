import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Circle steward workspace", () => {
  const source = readFileSync(new URL("./CircleRootAdmin.tsx", import.meta.url), "utf8");

  it("does not display fabricated relay metrics or contributor identities", () => {
    expect(source).not.toContain("87%");
    expect(source).not.toContain("92%");
    expect(source).not.toContain("142 orbits resolved");
    expect(source).not.toContain("98 orbits resolved");
  });

  it("does not claim unsupported admin controls were saved", () => {
    expect(source).not.toContain("Settings Updated");
    expect(source).not.toContain("Rules Saved");
    expect(source).not.toContain("General Settings");
    expect(source).toContain("not persisted or enforced");
    expect(source).toContain("server-enforced review workflows");
  });

  it("keeps shared member administration and the Charter path", () => {
    expect(source).toContain("Shared Circles are disabled in this build");
    expect(source).toContain("Save Charter");
    expect(source).toContain("fetchMembers(communityId)");
  });
});
