import { mkdtempSync, mkdirSync, chmodSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const scriptPath = resolve(process.cwd(), ".agents/skills/proof-agent/scripts/fact-check.sh");
const mirrorPath = resolve(process.cwd(), ".claude/skills/proof-agent/scripts/fact-check.sh");
const temporaryDirectories: string[] = [];

function runFactChecker(markdown: string) {
  const directory = mkdtempSync(join(tmpdir(), "mindspool-fact-check-"));
  temporaryDirectories.push(directory);
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const curlPath = join(bin, "curl");
  writeFileSync(curlPath, "#!/usr/bin/env bash\nprintf '200'\n", "utf8");
  chmodSync(curlPath, 0o755);
  const inputPath = join(directory, "claims.md");
  writeFileSync(inputPath, markdown, "utf8");

  return spawnSync("/bin/bash", [scriptPath, inputPath], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    },
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("proof-agent fact-check shell script", () => {
  it("keeps the two mirrored scripts byte-for-byte identical", () => {
    expect(readFileSync(scriptPath, "utf8")).toBe(readFileSync(mirrorPath, "utf8"));
  });

  it("extracts ordinary URLs and trims surrounding Markdown punctuation", () => {
    const result = runFactChecker("See [the security guide](https://docs.example.org/security).");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("URL https://docs.example.org/security → 200");
  });

  it("continues after the first successful validation and prints an accurate summary", () => {
    const result = runFactChecker("Reference: https://docs.example.org/security");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Pass: 1");
    expect(result.stdout).toContain("Fail: 0");
    expect(result.stdout).toContain("Warn: 0");
  });
});
