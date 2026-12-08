import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const manifest = JSON.parse(
  readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"),
) as { name: string; short_name: string; description: string };

describe("MindSpool public identity", () => {
  it("keeps browser and install metadata on the same product name", () => {
    expect(html).toContain("<title>MindSpool — Social Intelligence Network</title>");
    expect(html).toContain('name="application-name" content="MindSpool"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="MindSpool"');
    expect(manifest.name).toContain("MindSpool");
    expect(manifest.short_name).toBe("MindSpool");
    expect(html).not.toMatch(/<title>Brain Drain/i);
  });

  it("describes the product without the retired four-river messaging", () => {
    expect(manifest.description).toContain("social intelligence network");
    expect(manifest.description).not.toContain("4-river");
    expect(html).not.toContain("The Next Human LLM");
    expect(html).toMatch(/name="twitter:description"\s+content="[^"]*"\s*\/>/);
    expect(html).not.toMatch(/name="twitter:description"\s+content="[^"]*\n\s*\/>/);
  });

  it("documents Supabase Auth rather than the retired Firebase sign-in flow", () => {
    const terms = readFileSync(new URL("../public/terms-of-service.html", import.meta.url), "utf8");
    expect(terms).toContain("Supported sign-in is provided through Supabase Auth");
    expect(terms).toContain("verified Supabase user UUID as the canonical application identity");
    expect(terms).not.toContain("Supported sign-in is provided through Firebase Authentication");
  });
});
