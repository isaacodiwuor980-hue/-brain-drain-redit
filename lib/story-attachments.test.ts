import { describe, expect, it } from "vitest";
import {
  canAddStoryAttachment,
  hasStoryPayload,
  safeStoryLink,
  STORY_ATTACHMENT_LIMIT,
  storyFileKind,
  storyPublicationType,
  STORY_FILE_LIMIT,
  STORY_VIDEO_LIMIT,
} from "./story-attachments";
describe("story attachment validation", () => {
  it("accepts only web links without embedded credentials", () => {
    expect(safeStoryLink("https://example.com/test")).toBe("https://example.com/test");
    for (const value of ["javascript:alert(1)", "data:text/html,test", "https://u:p@example.com", "bad"]) expect(safeStoryLink(value)).toBeNull();
  });
  it("limits types and size", () => {
    expect(storyFileKind({ name: "a.png", type: "image/png", size: 100 })).toBe("image");
    expect(storyFileKind({ name: "a.mp4", type: "video/mp4", size: 100 })).toBe("video");
    expect(storyFileKind({ name: "a.webm", type: "video/webm", size: 100 })).toBe("video");
    expect(() => storyFileKind({ name: "a.mp4", type: "video/mp4", size: STORY_VIDEO_LIMIT + 1 })).toThrow(/10 MB/);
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


describe("Story attachment count limit", () => {
  it("allows up to ten attachments and blocks an eleventh", () => {
    expect(STORY_ATTACHMENT_LIMIT).toBe(10);
    expect(canAddStoryAttachment([])).toBe(true);
    expect(canAddStoryAttachment(Array.from({ length: 9 }))).toBe(true);
    expect(canAddStoryAttachment(Array.from({ length: 10 }))).toBe(false);
    expect(canAddStoryAttachment(Array.from({ length: 11 }))).toBe(false);
  });
});
