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

  it("serializes admin mutations with in-flight guards (M-1)", () => {
    // Re-entrancy guard inside the shared runner.
    expect(source).toContain("if (pendingAction) return;");
    // Every admin write button disables while a mutation is pending and
    // exposes aria-busy (approve, 3 role changes, transfer, charter).
    expect(source.match(/aria-busy=\{pendingAction ===/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    expect(source.match(/pendingAction !== null/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    // Member-list refresh failures are isolated from mutation success: the
    // refresh must never convert a committed mutation into a failure toast.
    expect(source).toContain("Member list is out of date");
  });
});

describe("stewardship transfer typed confirmation (E5)", () => {
  const source = readFileSync(new URL("./CircleRootAdmin.tsx", import.meta.url), "utf8")
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("never transfers on one click — the typed username must match first", () => {
    expect(source).toContain("transferConfirmName");
    expect(source).toContain("transferConfirmInput.trim() !== selectedMember.username");
    expect(source).toContain("Confirm transfer");
    expect(source).toContain("Type the member's username to confirm transfer");
  });

  it("keeps the transfer path serialized with the admin action runner", () => {
    expect(source).toContain('aria-busy={pendingAction === "transfer"}');
    expect(source).toContain("transferStewardship(communityId, selectedMember.username)");
  });
});
