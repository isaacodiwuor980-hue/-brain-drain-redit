import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("does not serialize unsupported photo data into message text and guards message writes", () => {
  const source = readFileSync(new URL("./MessagesPage.tsx", import.meta.url), "utf8");

  expect(source).not.toContain("FileReader");
  expect(source).not.toContain("readAsDataURL");
  expect(source).toContain("sendInFlightRef.current");
  expect(source).toContain("pendingMessageRef.current");
  expect(source).toContain("pendingConversationRef.current");
  expect(source).toContain("LEGACY_IMAGE_DATA_URL_RE");
  expect(source).toContain("sanitizeMessagePreview(conv.lastMessage)");
  expect(source).toContain("aria-label=\"Photo attachments unavailable\"");
  expect(source).toContain("data-testid=\"message-bubble\"");
  expect(source).toContain("Messages are limited to 5,000 characters.");
});
