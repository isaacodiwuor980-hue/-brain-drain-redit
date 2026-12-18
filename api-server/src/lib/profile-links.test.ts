import { describe, expect, it } from "vitest";
import { ProfileLinkSchema } from "./profile-links";

describe("ProfileLinkSchema", () => {
  it.each(["https://example.com", "http://example.com/path?q=1"])("accepts web URL %s", (value) => {
    expect(ProfileLinkSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.com/file",
    "mailto:user@example.com",
    "/relative/path",
  ])("rejects non-HTTP(S) link %s", (value) => {
    expect(ProfileLinkSchema.safeParse(value).success).toBe(false);
  });

  it("trims whitespace before validation", () => {
    expect(ProfileLinkSchema.parse("  https://example.com  ")).toBe("https://example.com");
  });
});
