import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("two-account acceptance suite fail-loud contract (P3)", () => {
  it("refuses to run without real connected credentials — exit 2, never green", () => {
    let stdout: string;
    let stderr: string;
    let status = 0;
    try {
      stdout = execFileSync("npx", ["tsx", "scripts/acceptance-two-account.ts"], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ACCEPTANCE_API_BASE: "",
          ACCEPTANCE_SUPABASE_URL: "",
          ACCEPTANCE_SUPABASE_ANON_KEY: "",
          ACCEPTANCE_USER_A_EMAIL: "",
          ACCEPTANCE_USER_A_PASSWORD: "",
          ACCEPTANCE_USER_B_EMAIL: "",
          ACCEPTANCE_USER_B_PASSWORD: "",
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string };
      status = e.status ?? 0;
      stdout = e.stdout ?? "";
      stderr = e.stderr ?? "";
    }
    expect(status).toBe(2);
    expect(stdout + stderr).toContain("GATE NOT RUN");
    expect(stdout + stderr).toContain("Never fabricate results");
  }, 60_000);
});
