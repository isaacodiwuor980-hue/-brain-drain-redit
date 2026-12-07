import { describe, expect, it } from "vitest";
import {
  hasStoryPayload,
  safeStoryLink,
  storyFileKind,
  storyPublicationType,
  STORY_FILE_LIMIT,
} from "./story-attachments";
describe("story attachment validation", () => {
  it("accepts only web links without embedded credentials", () => {
    expect(safeStoryLink("https://example.com/test")).toBe("https://example.com/test");
    for (const value of ["javascript:alert(1)", "data:text/html,test", "https://u:p@example.com", "bad"]) expect(safeStoryLink(value)).toBeNull();
  });
  it("limits types and size", () => {
    expect(storyFileKind({ name: "a.png", type: "image/png", size: 100 })).toBe("image");
    expect(storyFileKind({ name: "a.pdf", type: "application/pdf", size: 100 })).toBe("file");
    expect(storyFileKind({ name: "a.html", type: "text/html", size: 100 })).toBe("html");
    expect(() => storyFileKind({ name: "a.svg", type: "image/svg+xml", size: 1 })).toThrow();
    expect(() => storyFileKind({ name: "a.png", type: "image/png", size: STORY_FILE_LIMIT + 1 })).toThrow();
  });
});


describe("Story publication payloads", () => {
  it("allows text-only, attachment-only and combined Stories", () => {
    expect(hasStoryPayload("A note", [])).toBe(true);
    expect(hasStoryPayload("", [{ kind: "image" }])).toBe(true);
    expect(hasStoryPayload("  ", [{ kind: "file" }])).toBe(true);
    expect(hasStoryPayload("  ", [])).toBe(false);
  });

  it("classifies photo and document attachments as media Stories", () => {
    expect(storyPublicationType([])).toBe("note");
    expect(storyPublicationType([{ kind: "text" }])).toBe("note");
    expect(storyPublicationType([{ kind: "link" }])).toBe("note");
    expect(storyPublicationType([{ kind: "image" }])).toBe("media");
    expect(storyPublicationType([{ kind: "file" }])).toBe("media");
    expect(storyPublicationType([{ kind: "video" }])).toBe("media");
    expect(storyPublicationType([{ kind: "text" }, { kind: "image" }])).toBe("media");
  });
});
