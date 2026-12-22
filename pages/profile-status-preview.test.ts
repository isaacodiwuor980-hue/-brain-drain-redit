import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Blueprint §4.5: a control that accepts input and then discards it is worse
 * than no control. The Set Status dialog has no storage anywhere — no table, no
 * jsonb key, no API field — so its settings must look unavailable rather than
 * appear to save.
 */
describe("profile status dialog", () => {
  const source = readFileSync(new URL("./ProfilePage.tsx", import.meta.url), "utf8");

  it("does not offer a live expiration or visibility control", () => {
    expect(source).toContain('defaultValue="today" disabled');
    expect(source).toContain('defaultValue="everyone" disabled');
  });

  it("does not offer a live Busy Mode switch", () => {
    expect(source).toContain("Busy Mode not saved yet");
    // The sentence is a single literal; compare against the collapsed source so a
    // formatter cannot break the guard.
    const collapsed = source.replace(/\s+/g, " ");
    expect(collapsed).toContain("have no storage yet, so they are disabled rather than");
  });

  it("labels the action as a preview, not a save", () => {
    expect(source).toContain("Preview Status");
    expect(source).not.toContain(">Save Status<");
    expect(source).toContain("Status preview only");
  });
});
