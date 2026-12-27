import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

describe("operational scripts portability & syntax", () => {
  it("contains no hardcoded legacy workspace paths in operational scripts and passes bash syntax check", async () => {
    const entries = await readdir("scripts", { withFileTypes: true });
    const shellScripts = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".sh"))
      .map((entry) => path.join("scripts", entry.name))
      .sort();

    expect(shellScripts.length).toBeGreaterThan(0);

    for (const file of shellScripts) {
      const content = await readFile(file, "utf8");
      expect(content, `${file} still references hardcoded /home/z/my-project`).not.toContain(
        "/home/z/my-project",
      );
      expect(content, `${file} still references hardcoded BRAIN-DRAIN-latest-`).not.toContain(
        "BRAIN-DRAIN-latest-",
      );
      await execFileAsync("bash", ["-n", file]);
    }

    for (const file of [
      "scripts/verify-deletions.js",
      "scripts/verify-devdeps.js",
      "scripts/generate-pwa-icons.py",
      "scripts/move-client-deps.py",
    ]) {
      const content = await readFile(file, "utf8");
      expect(content, `${file} still references hardcoded /home/z/my-project`).not.toContain(
        "/home/z/my-project",
      );
      expect(content, `${file} still references hardcoded BRAIN-DRAIN-latest-`).not.toContain(
        "BRAIN-DRAIN-latest-",
      );
    }
  });
});
