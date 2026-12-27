import { describe, expect, it } from "vitest";
import type { Post } from "@/lib/types";
import { questionsForYou } from "./questions-for-you";

const post = (id: string, extra: Partial<Post>): Post =>
  ({ id, userId: "other", topicId: "t", content: id, reactions: {}, commentCount: 0, createdAt: 1, ...extra });

describe("questionsForYou", () => {
  const written = post("mine", { userId: "me", tags: ["Farming"] });

  it("offers open questions on the reader's subjects, least answered first", () => {
    const result = questionsForYou([
      written,
      post("busy", { postType: "question", tags: ["farming"], commentCount: 4 }),
      post("quiet", { postType: "question", tags: ["farming"] }),
      post("solved", { postType: "question", tags: ["farming"], isSolved: true }),
      post("elsewhere", { postType: "question", tags: ["cars"] }),
      post("own", { postType: "question", tags: ["farming"], userId: "me" }),
    ], "me");
    expect(result.map((item) => item.id)).toEqual(["quiet", "busy"]);
  });

  it("stays empty for someone who has not written yet", () => {
    expect(questionsForYou([post("q", { postType: "question", tags: ["farming"] })], "me")).toEqual([]);
  });
});
