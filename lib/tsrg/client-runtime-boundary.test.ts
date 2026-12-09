import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const clientRoots = ["components", "hooks", "pages", "lib", "src"];
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
const runtimeImport = /(?:from\\s*|import\\s*\\(\\s*)["'][^"']*(?:\\/tsrg(?:\\/|["'])|^tsrg(?:\\/|["'])/g;

function collectClientRuntimeFiles(directory: string, output: string[] = []): string[] {
  if (!existsSync(directory)) return output;
  for (const entry of readdirSync(directory)) {
    const absolute = path.join(directory, entry);
    const relative = path.relative(repositoryRoot, absolute).split(path.sep).join("/");
    if (relative === "lib/tsrg" || relative.startsWith("lib/tsrg/")) continue;
    if (entry === "node_modules" || entry === "dist" || entry === "build" || entry === "__tests__") continue;
    const stat = statSync(absolute);
    if (stat.isDirectory()) {
      collectClientRuntimeFiles(absolute, output);
      continue;
    }
    if (!sourceExtensions.has(path.extname(entry))) continue;
    if (/\\.(?:test|spec)\\.[^.]+$/.test(entry)) continue;
    output.push(absolute);
  }
  return output;
}

describe("online TSRG client/server boundary", () => {
  it("keeps TSRG scoring and ranking modules out of client runtime imports", () => {
    const violations: string[] = [];
    for (const root of clientRoots) {
      const files = collectClientRuntimeFiles(path.join(repositoryRoot, root));
      for (const file of files) {
        const source = readFileSync(file, "utf8");
        if (runtimeImport.test(source)) {
          violations.push(path.relative(repositoryRoot, file));
        }
        runtimeImport.lastIndex = 0;
      }
    }
    expect(violations).toEqual([]);
  });
});
