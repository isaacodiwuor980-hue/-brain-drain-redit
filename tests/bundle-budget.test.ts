import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain-ESM script by design (runs standalone in CI).
import { checkBundleBudget, DEFAULT_BUDGETS } from "../scripts/bundle-budget.mjs";

const ciSource = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const packageSource = readFileSync(new URL("../package.json", import.meta.url), "utf8");

describe("bundle budget enforcement (P4)", () => {
  it("passes when budgeted chunks stay within their ceilings", () => {
    const result = checkBundleBudget(
      [
        { name: "react-vendor-Ab12cd34.js", bytes: 220 * 1024 },
        { name: "radix-shell-Zz98yy77.js", bytes: 113 * 1024 },
      ],
    );
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("fails when a budgeted chunk grows past its ceiling", () => {
    const result = checkBundleBudget([
      { name: "react-vendor-Ab12cd34.js", bytes: 220 * 1024 + 1 },
      { name: "radix-shell-Zz98yy77.js", bytes: 1000 },
    ]);
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("react-vendor-Ab12cd34.js");
  });

  it("fails when a budgeted chunk disappears — chunking changes need deliberate review", () => {
    const result = checkBundleBudget([{ name: "index-Ab12cd34.js", bytes: 10 }]);
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("not found");
  });

  it("enforces the audit ceilings and is wired into CI + npm scripts", () => {
    expect(DEFAULT_BUDGETS).toEqual([
      { prefix: "react-vendor-", maxBytes: 220 * 1024 },
      { prefix: "radix-shell-", maxBytes: 113 * 1024 },
    ]);
    expect(ciSource).toContain("Bundle budget");
    expect(ciSource).toContain("bundle-budget.mjs");
    expect(packageSource).toContain('"budget"');
  });
});
