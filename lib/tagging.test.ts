import { describe, expect, it } from "vitest";
import {
  detectActiveTagTrigger,
  extractHashtagsFromText,
  extractMentionHandlesFromText,
  mergeTags,
  normalizeTagName,
  parseTagInputTokens,
  resolveMentionsForContent,
  splitRichTextSegments,
} from "./tagging";

describe("Facebook-style tagging helpers", () => {
  it("normalizes and parses manual tag inputs and hashtags safely", () => {
    expect(normalizeTagName("  #TypeScript  ")).toBe("TypeScript");
    expect(normalizeTagName("   ")).toBeNull();
    expect(normalizeTagName("a".repeat(41))).toBeNull();
    expect(parseTagInputTokens("#react, TypeScript, react, #systems")).toEqual([
      "react",
      "TypeScript",
      "systems",
    ]);
    expect(mergeTags(["React", "local"], ["#react", "Design"])).toEqual([
      "React",
      "local",
      "Design",
    ]);
  });

  it("extracts hashtags and mentions while ignoring URLs and email addresses", () => {
    const text = "Check https://example.com#section or email dev@example.com — cc @alice_dev on #LogicGraphs and #Systems.";
    expect(extractHashtagsFromText(text)).toEqual(["LogicGraphs", "Systems"]);
    expect(extractMentionHandlesFromText(text)).toEqual(["alice_dev"]);
    const segments = splitRichTextSegments(text);
    expect(segments.some((s) => s.type === "mention" && s.handle === "alice_dev")).toBe(true);
    expect(segments.some((s) => s.type === "hashtag" && s.tag === "LogicGraphs")).toBe(true);
    expect(segments.some((s) => s.type === "hashtag" && s.tag === "section")).toBe(false);
    expect(segments.some((s) => s.type === "mention" && s.handle === "example.com")).toBe(false);
  });

  it("detects @mention and #hashtag caret triggers accurately", () => {
    expect(detectActiveTagTrigger("Hello @ali", 10)).toEqual({
      kind: "mention",
      query: "ali",
      startIndex: 6,
      endIndex: 10,
    });
    expect(detectActiveTagTrigger("Working on #bra", 15)).toEqual({
      kind: "hashtag",
      query: "bra",
      startIndex: 11,
      endIndex: 15,
    });
    expect(detectActiveTagTrigger("mail@ali", 8)).toBeNull();
  });

  it("resolves explicit tagged people and inline @mentions without inventing IDs", () => {
    const resolved = resolveMentionsForContent(
      "Great work @alice and @bob!",
      [{ id: "u-carol", username: "@carol", displayName: "Carol Diaz" }],
      [{ id: "u-alice", username: "alice", displayName: "Alice Lin" }],
    );
    expect(resolved).toEqual([
      { id: "u-carol", username: "carol", displayName: "Carol Diaz" },
      { id: "u-alice", username: "alice", displayName: "Alice Lin" },
      { username: "bob", displayName: "bob" },
    ]);
  });
});
