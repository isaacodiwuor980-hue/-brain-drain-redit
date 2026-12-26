import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
describe("post composer save notice", () => {
  it("awaits storage and avoids claiming publication before confirmation", () => {
    const s=readFileSync(new URL("./PostCreator.tsx",import.meta.url),"utf8");
    expect(s).toContain("const outcome = await onPostCreated({ ...post, id: submissionIdentity.id });");
    expect(s).toContain("New posts start private. Public and Circle posts wait for moderation.");
    expect(s).toContain("New posts remain pending moderation until approved.");
    expect(s).not.toContain("If published, this post will be public");
    expect(s).toContain("Keep this editor open");
    expect(s).toContain('outcome.status !== "published"');
    expect(s).toContain('if (outcome.status !== "published") {');
    expect(s).toContain("setHasDeviceSavedDraft(true);");
    expect(s).toContain("const closeWarning = hasDeviceSavedDraft");
    expect(s).toContain("Your last submitted version is saved on this device.");
    expect(s).toContain('role="status"');
    expect(s).toContain("publicationNotice.description");
    expect(s).not.toContain("Your post is now live.");
    expect(s).not.toContain("Your answer has been published.");
    expect(s).not.toContain("Your question has been posted to the community.");
    expect(s).not.toContain("Your inline note is now in the feed.");
    expect(s).toContain('postType === "note"');
    expect(s).toContain('id="btn-submit-note"');
  });
});
