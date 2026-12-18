import { describe, expect, it } from "vitest";
import { safeHref } from "./safe-href";

describe("safeHref", () => {
  it("keeps http(s) links unchanged", () => {
    expect(safeHref("https://example.com/me")).toBe("https://example.com/me");
    expect(safeHref("http://example.com/me")).toBe("http://example.com/me");
    expect(safeHref("  https://example.com/me  ")).toBe("https://example.com/me");
  });

  it("prefixes a bare legacy value with https://", () => {
    expect(safeHref("example.com/me")).toBe("https://example.com/me");
  });

  it("refuses every non-HTTP scheme", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>1</script>",
      "ftp://example.com/a",
      "mailto:someone@example.com",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "//evil.example",
      "/relative/path",
      "java\tscript:alert(1)",
      "javascript\n:alert(1)",
      "https://exa mple.com",
      "",
      "   ",
    ]) {
      expect(safeHref(bad), bad).toBeNull();
    }
  });
});
