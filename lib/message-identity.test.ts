import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  exceedsMessageContentLimit,
  isOwnMessage,
  isSelfId,
  localParticipantIds,
  MAX_MESSAGE_CONTENT_LENGTH,
  otherParticipantId,
  participantInitials,
  selfSenderId,
} from "./message-identity";

describe("message identity (F10)", () => {
  it("treats both the real account id and the legacy sentinel as self", () => {
    expect(isSelfId("alice", "alice")).toBe(true);
    expect(isSelfId("me", "alice")).toBe(true);
    expect(isSelfId("bob", "alice")).toBe(false);
    // No owner (signed out) still recognises the legacy sentinel only.
    expect(isSelfId("me", null)).toBe(true);
    expect(isSelfId("alice", null)).toBe(false);
  });

  it("stamps locally authored records with the account id and requires an owner", () => {
    expect(selfSenderId("alice")).toBe("alice");
    expect(selfSenderId("guest-123")).toBe("guest-123");
    expect(localParticipantIds("alice", "bob")).toEqual(["alice", "bob"]);
    expect(localParticipantIds("guest-123", "Workshop notes")).toEqual(["guest-123", "Workshop notes"]);
    // Never fall back to the shared legacy "me" literal for a write.
    expect(() => selfSenderId(null)).toThrow(/owner/i);
    expect(() => localParticipantIds(null, "Workshop notes")).toThrow(/owner/i);
  });

  it("recognizes the current owner while preserving old local messages", () => {
    expect(isOwnMessage({ senderId: "user-a" }, "user-a")).toBe(true);
    expect(isOwnMessage({ senderId: "me" }, "user-a")).toBe(true);
    expect(isOwnMessage({ senderId: "user-b" }, "user-a")).toBe(false);
    expect(isOwnMessage({ senderId: "user-a", isOwn: false }, "user-a")).toBe(false);
    expect(isOwnMessage({ senderId: "user-b", isOwn: true }, "user-a")).toBe(true);
  });

  it("finds the other participant without mistaking the owner for a peer", () => {
    expect(otherParticipantId(["alice", "bob"], "alice")).toBe("bob");
    expect(otherParticipantId(["me", "bob"], "alice")).toBe("bob");
    expect(otherParticipantId(["alice"], "alice")).toBeNull();
    expect(otherParticipantId(undefined, "alice")).toBeNull();
    expect(participantInitials(["alice", "bob"], "alice")).toBe("BO");
    expect(participantInitials([], "alice")).toBe("??");
  });

  it("uses the server isOwn flag first and falls back to the sender id", () => {
    expect(isOwnMessage({ isOwn: true, senderId: "member" }, "alice")).toBe(true);
    expect(isOwnMessage({ isOwn: false, senderId: "alice" }, "alice")).toBe(false);
    expect(isOwnMessage({ senderId: "alice" }, "alice")).toBe(true);
    expect(isOwnMessage({ senderId: "me" }, "alice")).toBe(true);
    expect(isOwnMessage({ senderId: "bob" }, "alice")).toBe(false);
  });

  it("mirrors the shared server content cap of 5 000 characters", () => {
    expect(MAX_MESSAGE_CONTENT_LENGTH).toBe(5000);
    expect(exceedsMessageContentLimit("a".repeat(5000))).toBe(false);
    expect(exceedsMessageContentLimit("a".repeat(5001))).toBe(true);
  });
});

describe("MessagesPage honesty (F10 source rail)", () => {
  const source = readFileSync(new URL("../pages/MessagesPage.tsx", import.meta.url), "utf8");

  it("no longer hardcodes the legacy me identity", () => {
    expect(source).not.toContain('senderId: "me"');
    expect(source).not.toContain('participantIds: ["me"');
    expect(source).not.toContain('id !== "me"');
    expect(source).toContain("selfSenderId(ownerId)");
    expect(source).toContain("localParticipantIds(ownerId, participantId)");
    expect(source).toContain("otherParticipantId(");
    expect(source).toContain("isOwnMessage(msg, ownerId)");
  });

  it("refuses to embed a base64 image in a message body", () => {
    expect(source).not.toContain("readAsDataURL");
    expect(source).toContain("Photo attachments aren't supported yet");
    expect(source).toContain("Messages are limited to text (up to 5,000 characters)");
    expect(source).toContain("exceedsMessageContentLimit(");
    expect(source).toContain("maxLength={MAX_MESSAGE_CONTENT_LENGTH}");
  });
});
