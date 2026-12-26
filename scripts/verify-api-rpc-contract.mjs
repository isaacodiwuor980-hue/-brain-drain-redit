import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readSqlMap(relDir) {
  const dir = path.join(ROOT, relDir);
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return new Map();
  }
  const map = new Map();
  const fnRe = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.|private\.)?([a-z0-9_]+)\s*\(/gi;
  for (const name of names.filter((f) => f.endsWith(".sql")).sort()) {
    const content = await readFile(path.join(dir, name), "utf8");
    for (const match of content.matchAll(fnRe)) {
      const fn = match[1];
      if (!map.has(fn)) map.set(fn, []);
      map.get(fn).push(`${relDir}/${name}`);
    }
  }
  return map;
}

export async function auditApiRpcContract() {
  const [migrations, proposals, primaryHistory, liveReviewed] = await Promise.all([
    readSqlMap("supabase/migrations"),
    readSqlMap("supabase/proposals"),
    readSqlMap("supabase/primary-history"),
    readSqlMap("supabase/live-reviewed"),
  ]);

  const routesDir = path.join(ROOT, "api-server/src/routes");
  const routeFiles = (await readdir(routesDir))
    .filter((file) => file.endsWith(".ts") && !file.includes(".test."))
    .sort();

  const rpcCallRe = /supabase\.rpc\s*(?:<[\s\S]*?>)?\s*\(\s*["'`]([a-z0-9_]+)["'`]/g;
  const entries = [];
  for (const file of routeFiles) {
    const src = await readFile(path.join(routesDir, file), "utf8");
    for (const match of src.matchAll(rpcCallRe)) {
      const rpc = match[1];
      const inMigrations = migrations.get(rpc) ?? [];
      const inProposals = proposals.get(rpc) ?? [];
      const inArchive = [...(primaryHistory.get(rpc) ?? []), ...(liveReviewed.get(rpc) ?? [])];
      const status =
        inMigrations.length > 0
          ? "active_migration"
          : inProposals.length > 0
            ? "proposal_only"
            : inArchive.length > 0
              ? "legacy_archive_only"
              : "missing";
      entries.push({
        routeFile: `api-server/src/routes/${file}`,
        rpc,
        status,
        sqlSources: [...inMigrations, ...inProposals, ...inArchive],
      });
    }
  }

  const missing = entries.filter((entry) => entry.status === "missing");
  return {
    totalCalls: entries.length,
    uniqueRpcs: new Set(entries.map((entry) => entry.rpc)).size,
    counts: {
      active_migration: entries.filter((e) => e.status === "active_migration").length,
      proposal_only: entries.filter((e) => e.status === "proposal_only").length,
      legacy_archive_only: entries.filter((e) => e.status === "legacy_archive_only").length,
      missing: missing.length,
    },
    missing,
    entries,
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const report = await auditApiRpcContract();
  process.stdout.write(
    `API-to-SQL RPC contract: ${report.totalCalls} calls (${report.uniqueRpcs} unique RPCs) — ` +
      `${report.counts.active_migration} active, ${report.counts.proposal_only} proposal-only, ` +
      `${report.counts.legacy_archive_only} archive-only, ${report.counts.missing} missing.\n`,
  );
  if (report.missing.length > 0) {
    for (const item of report.missing) {
      process.stderr.write(`MISSING SQL RPC: ${item.rpc} referenced in ${item.routeFile}\n`);
    }
    process.exitCode = 1;
  }
}
