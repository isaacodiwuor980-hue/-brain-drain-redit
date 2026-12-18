#!/usr/bin/env node
/**
 * Bundle budget enforcement (audit P4 item 12).
 *
 * Fails when a budgeted chunk grows past its ceiling (react-vendor 220 KB,
 * radix-shell 113 KB — the largest chunks at audit time) OR when a budgeted
 * chunk disappears (renamed/split chunking must re-review budgets
 * deliberately). Lighthouse TBT remains a manual/CI-browser gate (chromium
 * is unavailable in this environment) — do not fake it here.
 *
 * Usage: node scripts/bundle-budget.mjs [assetsDir]   (default: dist/assets)
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

export const DEFAULT_BUDGETS = [
  { prefix: "react-vendor-", maxBytes: 220 * 1024 },
  { prefix: "radix-shell-", maxBytes: 113 * 1024 },
];

/** Pure budget check — exported for unit tests. */
export function checkBundleBudget(files, budgets = DEFAULT_BUDGETS) {
  const violations = [];
  const matched = {};
  for (const rule of budgets) {
    const candidates = files.filter((f) => path.basename(f.name).startsWith(rule.prefix) && f.name.endsWith(".js"));
    if (candidates.length === 0) {
      violations.push(`budgeted chunk ${rule.prefix}* not found — chunking changed; re-review budgets deliberately`);
      continue;
    }
    const largest = candidates.reduce((a, b) => (b.bytes > a.bytes ? b : a));
    matched[rule.prefix] = largest;
    if (largest.bytes > rule.maxBytes) {
      violations.push(
        `${largest.name} is ${largest.bytes} bytes — exceeds ${rule.prefix}* budget of ${rule.maxBytes} bytes`,
      );
    }
  }
  return { ok: violations.length === 0, violations, matched };
}

function main() {
  const dir = process.argv[2] ?? "dist/assets";
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    console.error(`bundle-budget: cannot read ${dir} — run "npm run build" first.`);
    process.exit(1);
  }
  const files = names.map((name) => ({ name, bytes: statSync(path.join(dir, name)).size }));
  console.log(`bundle-budget: ${files.length} files in ${dir}`);
  for (const f of [...files].sort((a, b) => b.bytes - a.bytes)) {
    console.log(`  ${String(f.bytes).padStart(9)}  ${f.name}`);
  }
  const result = checkBundleBudget(files);
  for (const v of result.violations) console.error(`bundle-budget VIOLATION: ${v}`);
  if (!result.ok) process.exit(1);
  console.log("bundle-budget: all budgets respected.");
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main();
}
