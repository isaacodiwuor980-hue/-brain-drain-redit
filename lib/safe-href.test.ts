import { describe, expect, it } from "vitest";
import { safeHref } from "./safe-href";

describe("safeHref", () => {
  it("accepts HTTP and HTTPS links", () => {
    expect(safeHref("https://example.com/path")).toBe("https://example.com/path");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
  });
  it("upgrades bare domains to HTTPS", () => {
    expect(safeHref("example.com/about")).toBe("https://example.com/about");
  });
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.com/file",
    "mailto:user@example.com",
    "//example.com/path",
    "https://user:password@example.com",
    "https://evil.com\\@good.com",
    "localhost",
    "foo",
    "https://localhost/admin",
    "",
    "   ",
  ])("rejects unsafe or non-web link %s", (value) => {
    expect(safeHref(value)).toBeNull();
  });
  it("rejects control characters and oversized values", () => {
    expect(safeHref("https://example.com/\nheader")).toBeNull();
    expect(safeHref("https://example.com/" + "x".repeat(2050))).toBeNull();
  });
});
