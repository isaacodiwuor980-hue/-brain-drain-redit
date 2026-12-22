import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolveBuildVersion, stampBuildVersion } from "../lib/build-version";

const viteConfigSource = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");

describe("build-version stamping (L-2)", () => {
  it("resolves the commit identity from deploy envs, then git, then unknown", () => {
    expect(resolveBuildVersion({ RENDER_GIT_COMMIT: "aaaa111", COMMIT_REF: "bbbb222", SOURCE_COMMIT: "cccc333", BUILD_DATE: "2026-12-18" }, "dddd444")).toBe("2026-12-18-aaaa111");
    expect(resolveBuildVersion({ COMMIT_REF: "bbbb222", SOURCE_COMMIT: "cccc333", BUILD_DATE: "2026-12-18" }, "dddd444")).toBe("2026-12-18-bbbb222");
    expect(resolveBuildVersion({ SOURCE_COMMIT: "cccc333", BUILD_DATE: "2026-12-18" }, "dddd444")).toBe("2026-12-18-cccc333");
    expect(resolveBuildVersion({ BUILD_DATE: "2026-12-18" }, "dddd444")).toBe("2026-12-18-dddd444");
    expect(resolveBuildVersion({ BUILD_DATE: "2026-12-18" }, null)).toBe("2026-12-18-unknown");
  });

  it("stamps only the build-version meta content, leaving the rest of the document intact", () => {
    const html = '<head><meta name="build-version" content="stale-literal" /><title>x</title></head>';
    const stamped = stampBuildVersion(html, "2026-12-18-abc123");
    expect(stamped).toContain('content="2026-12-18-abc123"');
    expect(stamped).not.toContain("stale-literal");
    expect(stamped).toContain("<title>x</title>");
  });

  it("wires the stamp into the Vite build via transformIndexHtml", () => {
    expect(viteConfigSource).toContain("transformIndexHtml");
    expect(viteConfigSource).toContain("stampBuildVersion");
  });
});
