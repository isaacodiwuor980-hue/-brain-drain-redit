import { describe, expect, it } from "vitest";
import { renderDataQualityPage } from "../lib/data-quality-page";

describe("data-quality SSR template escaping (deep-debug 2026-12-18)", () => {
  it("neutralizes attribute breakout attempts in the origin", () => {
    const html = renderDataQualityPage({
      origin: 'https://x.com"/><script>alert(1)</script><link href="',
    });
    // The raw payload must never appear unescaped outside the JSON-LD block.
    expect(html).not.toContain('href="https://x.com"/><script>');
    expect(html).toContain("&quot;");
    expect(html).toContain("&lt;script&gt;");
  });

  it("never lets a payload terminate the JSON-LD script block", () => {
    const html = renderDataQualityPage({ origin: "https://x.com</script><script>alert(1)" });
    const ldMatch = html.match(/<script type="application\/ld\+json">\n([\s\S]*?)\n<\/script>/);
    expect(ldMatch).not.toBeNull();
    const ld = ldMatch![1];
    expect(ld).not.toContain("</script>");
    expect(ld).toContain("\\u003c/script>");
    // And the JSON-LD must still parse after un-escaping.
    expect(() => JSON.parse(ld)).not.toThrow();
  });

  it("renders a clean page for a normal origin", () => {
    const html = renderDataQualityPage({ origin: "https://mindspool.app" });
    expect(html).toContain('href="https://mindspool.app/data-quality"');
  });
});
