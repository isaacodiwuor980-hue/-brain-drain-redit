import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Strip comments so explanatory prose cannot trip the source assertions.
const raw = readFileSync(new URL("./CommentThread.tsx", import.meta.url), "utf8");
const source = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("comment submit busy affordance (M-3)", () => {
  it("disables both Post buttons and the edit Save while a write is in flight", () => {
    expect(source).toContain("disabled={!inlineContent.trim() || isSubmitting}");
    expect(source).toContain("disabled={!content.trim() || isSubmitting}");
    expect(source).toContain("disabled={!editDraft.trim() || isSubmitting}");
  });

  it("exposes pending state to assistive tech and swaps the labels", () => {
    expect(source).toContain('aria-busy={isSubmitting}');
    expect(source).toContain('"Posting…"');
    expect(source).toContain('"Saving…"');
  });

  it("guards edit-save re-entry and always releases the busy flag", () => {
    expect(source).toContain("if (isSubmitting) return;");
    // Both submit paths must reset the flag in finally.
    expect((source.match(/setIsSubmitting\(false\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((source.match(/finally \{/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
