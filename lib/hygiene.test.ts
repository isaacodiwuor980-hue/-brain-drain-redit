import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * F12 hygiene rail. Pins the accessibility / safety items the zero-trust audit
 * flagged so they cannot silently regress:
 *   - no `window.open(..., "_blank")` without `noopener`;
 *   - no index-based React keys (`key={i}` / `key={idx}` / `key={index}`);
 *   - no icon-only `<Button size="icon">` without an accessible name;
 *   - the shared consent pages are real HTML documents, not raw Markdown.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules", "dist", "build", "coverage", ".git", ".agents", ".claude", ".arena",
  ".cache", ".vite", "test-results", "playwright-report", "api-server", "supabase",
  "scripts", "tests", "public", "upload", "docs", "download", "netlify", "worker",
]);

function collectTsx(location: string, output: string[] = []): string[] {
  for (const entry of readdirSync(location)) {
    if (SKIP_DIRS.has(entry)) continue;
    const absolute = path.join(location, entry);
    const stat = statSync(absolute);
    if (stat.isDirectory()) {
      collectTsx(absolute, output);
      continue;
    }
    if (!entry.endsWith(".tsx")) continue;
    if (/\.(test|spec)\.tsx$/.test(entry)) continue;
    output.push(path.relative(repositoryRoot, absolute).split(path.sep).join("/"));
  }
  return output;
}

const tsxFiles = collectTsx(repositoryRoot);
const read = (relative: string) => readFileSync(path.join(repositoryRoot, relative), "utf8");

describe("F12 hygiene rail", () => {
  it("opens external links with noopener", () => {
    const offenders: string[] = [];
    for (const file of tsxFiles) {
      const text = read(file);
      for (const match of text.matchAll(/window\.open\(([^;]*?)\);/g)) {
        const call = match[0];
        if (call.includes("noopener")) continue;
        offenders.push(`${file}: ${call.slice(0, 90)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never keys a list by its array index", () => {
    const offenders: string[] = [];
    for (const file of tsxFiles) {
      const text = read(file);
      if (/key=\{(?:i|idx|index)\}/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("gives every icon-only Button an accessible name", () => {
    // Scan the real opening tag: from `<Button` to the `>` that closes it,
    // tracking JSX-expression braces so `onClick={() => …}` does not end the
    // tag early. The tag must carry aria-label / aria-labelledby / title.
    const offenders: string[] = [];
    for (const file of tsxFiles) {
      const text = read(file);
      for (let start = text.indexOf("<Button"); start !== -1; start = text.indexOf("<Button", start + 1)) {
        let braces = 0;
        let quote: string | null = null;
        let end = -1;
        for (let i = start + "<Button".length; i < text.length; i += 1) {
          const ch = text[i];
          if (quote) {
            if (ch === "\\") { i += 1; continue; }
            if (ch === quote) quote = null;
            continue;
          }
          if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
          if (ch === "{") braces += 1;
          else if (ch === "}") braces -= 1;
          else if (ch === ">" && braces <= 0) { end = i + 1; break; }
        }
        if (end === -1) continue; // fragment/generic edge case — not a tag
        const tag = text.slice(start, end);
        if (!/size=["']icon["']/.test(tag)) continue;
        if (/aria-label=|aria-labelledby=|title=/.test(tag)) continue;
        const line = text.slice(0, start).split("\n").length;
        offenders.push(`${file}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("clears component-scoped timeouts through useTimeout", () => {
    // The four post-action timers flagged by the audit must go through the
    // mount/unmount-safe hook instead of a bare setTimeout in a click handler.
    for (const file of [
      "ReportBugModal.tsx",
      "RuntimeEngine.tsx",
      "runtime/BrainChatRuntime.tsx",
      "ShareBrainModal.tsx",
    ]) {
      const text = read(file);
      expect(text, file).not.toMatch(/(?<!\w)setTimeout\(/);
      expect(text, file).toContain("useTimeout");
    }
    const hook = read("hooks/use-timeout.ts");
    expect(hook).toContain("useEffect(() => cancel, [cancel])");
    expect(hook).toContain("clearTimeout(");
  });

  it("tells the truth about bug-report egress", () => {
    const modal = read("ReportBugModal.tsx");
    expect(modal).toContain("no\n                support upload in this build");
    expect(modal).toContain("Save on this device");
    expect(modal).toContain("It has not been sent to support.");
  });

  it("ships the consent pages as real HTML documents", () => {
    for (const [file, title] of [
      ["public/privacy-policy.html", "Privacy Policy"],
      ["public/terms-of-service.html", "Terms of Service"],
    ] as const) {
      const html = read(file);
      expect(html.startsWith("<!doctype html>"), file).toBe(true);
      expect(html).toContain("<title>");
      expect(html).toContain(title);
      expect(html).toContain('name="viewport"');
      expect(html).toMatch(/<h1>[^<]+<\/h1>/);
      expect(html).not.toMatch(/^## /m);
      expect(html).toContain("</html>");
    }
    const privacy = read("public/privacy-policy.html");
    expect(privacy).toContain("Supabase Auth");
    expect(privacy).toContain("not a legal opinion");
    const terms = read("public/terms-of-service.html");
    expect(terms).toContain("Supported sign-in is provided through Supabase Auth");
    expect(terms).toContain("verified Supabase user UUID as the canonical application identity");
  });
});
