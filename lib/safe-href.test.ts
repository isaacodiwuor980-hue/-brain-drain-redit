import { describe, expect, it } from "vitest";
import { safeCssImageUrl, safeHref } from "./safe-href";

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
    "https://example.com\\path",
    "https://intranet/admin",
    "https://user:password@example.com",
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

describe("safeCssImageUrl", () => {
  it("accepts safe HTTPS URLs and raster base64 data URIs", () => {
    expect(safeCssImageUrl("https://cdn.example.com/cover.jpg")).toBe(
      "https://cdn.example.com/cover.jpg",
    );
    expect(safeCssImageUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
  });

  it.each([
    'https://cdn.example.com/a");background:url(https://evil.example',
    "https://cdn.example.com/a'b.png",
    "https://cdn.example.com/a(1).png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "javascript:alert(1)",
    "example.com/bare-domain.png",
    "",
  ])("rejects CSS injection or unsafe image URI %s", (value) => {
    expect(safeCssImageUrl(value)).toBeNull();
  });
});
