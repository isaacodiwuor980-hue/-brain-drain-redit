import { describe, expect, it } from "vitest";
import { isOwnMessage, localParticipantIds, MAX_MESSAGE_CONTENT_LENGTH, otherParticipantId, selfSenderId } from "./message-identity";

describe("local message identity", () => {
  it("uses the active owner ID rather than a shared literal sender", () => {
    expect(selfSenderId("guest-123")).toBe("guest-123");
    expect(localParticipantIds("guest-123", "Workshop notes")).toEqual(["guest-123", "Workshop notes"]);
    expect(() => selfSenderId(null)).toThrow(/owner/i);
    expect(() => localParticipantIds(null, "Workshop notes")).toThrow(/owner/i);
  });

  it("resolves peers for new owner-ID and legacy local conversations", () => {
    expect(otherParticipantId(["user-a", "Workshop notes"], "user-a")).toBe("Workshop notes");
    expect(otherParticipantId(["me", "Old local label"], "user-a")).toBe("Old local label");
    expect(otherParticipantId(["user-a"], "user-a")).toBeNull();
  });

  it("recognizes the current owner while preserving old local messages", () => {
    expect(isOwnMessage({ senderId: "user-a" }, "user-a")).toBe(true);
    expect(isOwnMessage({ senderId: "me" }, "user-a")).toBe(true);
    expect(isOwnMessage({ senderId: "user-b" }, "user-a")).toBe(false);
    expect(isOwnMessage({ senderId: "user-a", isOwn: false }, "user-a")).toBe(false);
    expect(isOwnMessage({ senderId: "user-b", isOwn: true }, "user-a")).toBe(true);
  });

  it("keeps the message content limit consistent", () => {
    expect(MAX_MESSAGE_CONTENT_LENGTH).toBe(5000);
  });
});
