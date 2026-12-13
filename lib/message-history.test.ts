import { describe, expect, it } from "vitest";
import type { Message } from "./types";
import { mergeMessageHistoryPages } from "./message-history";

function message(id: string, createdAt: number, content = id): Message {
  return {
    id,
    conversationId: "dm-test",
    senderId: "member",
    senderName: "Member",
    isOwn: false,
    content,
    createdAt,
  };
}

describe("message history page merge", () => {
  it("preserves older pages and merges new messages from the refreshed latest page", () => {
    const oldPage = {
      messages: [
        message("old-1", 100),
        message("old-2", 200),
      ],
    };
    const olderPage = {
      messages: [
        message("older-1", 10),
        message("older-2", 20),
      ],
    };
    const latestPage = {
      messages: [
        message("old-2", 200, "updated from latest"),
        message("new-1", 300),
      ],
    };

    const merged = mergeMessageHistoryPages([oldPage, olderPage], latestPage);

    expect(merged.map((item) => item.id)).toEqual(["older-1", "older-2", "old-1", "old-2", "new-1"]);
    expect(merged.find((item) => item.id === "old-2")?.content).toBe("updated from latest");
  });

  it("keeps each message once when refreshed pages overlap", () => {
    const page = { messages: [message("same", 100)] };
    expect(mergeMessageHistoryPages([page, page], page)).toHaveLength(1);
  });

  it("returns an empty list when no page has loaded", () => {
    expect(mergeMessageHistoryPages([])).toEqual([]);
  });
});
