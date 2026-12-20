#!/usr/bin/env node
/**
 * Read-only static check verifying every `supabase.rpc(...)` binding in
 * `api-server/src/routes/*.ts` is tracked in
 * `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md` (so new RPCs cannot ship
 * undocumented against primary/staging schema drift).
 */
import fs from "node:fs";
import path from "node:path";

const ROUTES_DIR = path.resolve("api-server/src/routes");
const MATRIX_FILE = path.resolve("docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md");
const RPC_RE = /supabase\.rpc\s*(?:<[^>]+>)?\s*\(\s*["'`]([a-z0-9_]+)["'`]/g;

const matrix = fs.readFileSync(MATRIX_FILE, "utf8");
const files = fs
  .readdirSync(ROUTES_DIR)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  .sort();

const bindings = new Set();
for (const file of files) {
  const source = fs.readFileSync(path.join(ROUTES_DIR, file), "utf8");
  for (const match of source.matchAll(RPC_RE)) {
    bindings.add(`${match[1]} (${file})`);
  }
}

// Note: the matrix explicitly lists the 31 non-common RPCs (25 staging-only,
// 1 primary-only, 5 proposal-only). Print total and flag any RPC missing from
// BOTH the matrix doc AND the repo's supabase/ directory.
const supabaseSql = [];
for (const sub of ["migrations", "proposals"]) {
  const dir = path.resolve("supabase", sub);
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".sql"))) {
    supabaseSql.push(fs.readFileSync(path.join(dir, file), "utf8"));
  }
}
const allSql = supabaseSql.join("\n");

const undocumented = [];
for (const entry of [...bindings].sort()) {
  const rpc = entry.split(" ")[0];
  if (!matrix.includes(`\`${rpc}\``) && !allSql.includes(rpc)) {
    undocumented.push(entry);
  }
}

console.log(`verify-api-rpc-contract: ${bindings.size} unique API RPC bindings scanned`);
if (undocumented.length > 0) {
  console.error("RPCs absent from both matrix doc and supabase/{migrations,proposals}:");
  for (const item of undocumented) console.error(`  - ${item}`);
  process.exit(1);
}
console.log("verify-api-rpc-contract: OK (all API RPC bindings backed by matrix or SQL source)");
