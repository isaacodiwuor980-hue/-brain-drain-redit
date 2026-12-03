import { afterEach, describe, expect, it, vi } from "vitest";

const previous = process.env.CSP_FRAME_ANCESTORS;
afterEach(() => {
  if (previous === undefined) delete process.env.CSP_FRAME_ANCESTORS;
  else process.env.CSP_FRAME_ANCESTORS = previous;
  vi.resetModules();
});

describe("CSP frame ancestor configuration", () => {
  it("defaults to same-origin framing only", async () => {
    delete process.env.CSP_FRAME_ANCESTORS;
    vi.resetModules();
    const { config } = await import("./config");
    expect(config.frameAncestors).toEqual(["'self'"]);
  });

  it("accepts explicit exact HTTPS preview origins", async () => {
    process.env.CSP_FRAME_ANCESTORS = "'self',https://preview.example.com,https://preview-two.example.com:8443";
    vi.resetModules();
    const { config } = await import("./config");
    expect(config.frameAncestors).toEqual([
      "'self'",
      "https://preview.example.com",
      "https://preview-two.example.com:8443",
    ]);
  });

  it("accepts local HTTP only for localhost development", async () => {
    process.env.CSP_FRAME_ANCESTORS = "'self',http://localhost:5173";
    vi.resetModules();
    const { config } = await import("./config");
    expect(config.frameAncestors).toEqual(["'self'", "http://localhost:5173"]);
  });

  it.each([
    "https://*.example.com",
    "http://preview.example.com",
    "https://example.com/path",
    "https://user:password@example.com",
    "",
  ])("rejects unsafe or non-origin frame ancestor %s", async (value) => {
    process.env.CSP_FRAME_ANCESTORS = value;
    vi.resetModules();
    await expect(import("./config")).rejects.toThrow(/CSP_FRAME_ANCESTORS/);
  });
});
