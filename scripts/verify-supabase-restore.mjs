#!/usr/bin/env node
/**
 * Isolated Supabase restore verification harness (W6):
 *   - Verifies encrypted bundle manifest SHA-256 digests & pg_restore TOC schemas
 *   - Enforces a hard safety guard refusing Primary (`reemwkxwtchqsjjmtjuh`)
 *   - Queries the isolated restored PostgreSQL catalog for:
 *       * auth.users + storage.buckets (`stories-media` MUST be public=false)
 *       * 0 PUBLIC/anon/authenticated grants on public tables
 *       * 0 PUBLIC/anon/authenticated USAGE/EXECUTE on private & tsrg_private
 *       * 0 anon/authenticated EXECUTE on public functions
 *       * RLS enabled across every public base table
 *       * 0 enabled server_feature_flags
 *   - Re-hashes every restored Storage object byte-for-byte against manifest.json
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROTECTED_PRIMARY_PROJECT_REF = "reemwkxwtchqsjjmtjuh";

export function assertIsolatedTarget(targetUrlOrRef) {
  const value = String(targetUrlOrRef ?? "").trim();
  if (!value) throw new Error("Isolated restore target URL is required");
  if (value.includes(PROTECTED_PRIMARY_PROJECT_REF)) {
    throw new Error(
      `Refusing restore verification against protected Primary project ${PROTECTED_PRIMARY_PROJECT_REF}`,
    );
  }
}

export async function verifyIsolatedRestoreCatalog(
  queryFn,
  { minUsers = 1, minMigrations = 0, allowEnabledFlags = false } = {},
) {
  const findings = [];

  const usersRes = await queryFn("SELECT count(*)::int AS cnt FROM auth.users");
  const userCount = Number(usersRes.rows?.[0]?.cnt ?? 0);
  if (userCount < minUsers) {
    findings.push(`auth.users count ${userCount} is below expected minimum ${minUsers}`);
  }

  const bucketsRes = await queryFn("SELECT id, public FROM storage.buckets ORDER BY id");
  const buckets = bucketsRes.rows ?? [];
  const storiesBucket = buckets.find((b) => b.id === "stories-media");
  if (!storiesBucket) {
    findings.push("storage.buckets is missing stories-media");
  } else if (storiesBucket.public !== false) {
    findings.push("storage.buckets stories-media MUST NOT be public");
  }

  if (minMigrations > 0) {
    const migRes = await queryFn(
      "SELECT count(*)::int AS cnt FROM supabase_migrations.schema_migrations",
    );
    const migCount = Number(migRes.rows?.[0]?.cnt ?? 0);
    if (migCount < minMigrations) {
      findings.push(
        `supabase_migrations.schema_migrations count ${migCount} is below expected ${minMigrations}`,
      );
    }
  }

  const tableGrantsRes = await queryFn(`
    SELECT table_name, grantee, privilege_type
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND grantee IN ('PUBLIC', 'anon', 'authenticated')
     ORDER BY table_name, grantee, privilege_type
  `);
  if ((tableGrantsRes.rows ?? []).length > 0) {
    findings.push(
      `Residual public table grants for browser/PUBLIC roles: ${JSON.stringify(tableGrantsRes.rows)}`,
    );
  }

  const columnGrantsRes = await queryFn(`
    SELECT table_name, column_name, grantee, privilege_type
      FROM information_schema.column_privileges
     WHERE table_schema = 'public'
       AND grantee IN ('PUBLIC', 'anon', 'authenticated')
     ORDER BY table_name, column_name, grantee, privilege_type
  `);
  if ((columnGrantsRes.rows ?? []).length > 0) {
    findings.push(
      `Residual public column grants for browser/PUBLIC roles: ${JSON.stringify(columnGrantsRes.rows)}`,
    );
  }

  const privateSchemaRes = await queryFn(`
    SELECT
      (EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'private') AND (
        has_schema_privilege('anon', 'private', 'USAGE') OR
        has_schema_privilege('authenticated', 'private', 'USAGE')
      )) AS browser_private_usage,
      (EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'tsrg_private') AND (
        has_schema_privilege('anon', 'tsrg_private', 'USAGE') OR
        has_schema_privilege('authenticated', 'tsrg_private', 'USAGE')
      )) AS browser_tsrg_private_usage
  `);
  const privRow = privateSchemaRes.rows?.[0];
  if (privRow?.browser_private_usage || privRow?.browser_tsrg_private_usage) {
    findings.push("anon or authenticated retains USAGE on private/tsrg_private schema");
  }

  // Only the two reviewed private.* RLS policy helper predicates may retain
  // authenticated EXECUTE (never PUBLIC or anon, and only while schema USAGE
  // on private remains revoked above).
  const fnGrantsRes = await queryFn(`
    SELECT n.nspname AS schema_name,
           p.proname AS function_name,
           pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private', 'tsrg_private')
       AND p.prokind IN ('f', 'p')
       AND (
         has_function_privilege('public', p.oid, 'EXECUTE')
         OR has_function_privilege('anon', p.oid, 'EXECUTE')
         OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
       )
       AND NOT (
         n.nspname = 'private'
         AND p.proname IN (
           'can_self_join_public_community_v1',
           'is_current_user_conversation_participant'
         )
         AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
       )
     ORDER BY n.nspname, p.proname
  `);
  if ((fnGrantsRes.rows ?? []).length > 0) {
    findings.push(
      `Residual PUBLIC/anon/authenticated EXECUTE function grants: ${JSON.stringify(fnGrantsRes.rows)}`,
    );
  }

  const noRlsRes = await queryFn(`
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND c.relrowsecurity IS NOT TRUE
     ORDER BY c.relname
  `);
  if ((noRlsRes.rows ?? []).length > 0) {
    findings.push(
      `Public tables without RLS enabled: ${noRlsRes.rows.map((r) => r.relname).join(", ")}`,
    );
  }

  if (!allowEnabledFlags) {
    const flagsRes = await queryFn(
      "SELECT name FROM public.server_feature_flags WHERE enabled = true ORDER BY name",
    );
    if ((flagsRes.rows ?? []).length > 0) {
      findings.push(
        `server_feature_flags enabled during restore check: ${flagsRes.rows.map((r) => r.name).join(", ")}`,
      );
    }
  }

  if (findings.length > 0) {
    throw new Error(`Isolated restore catalog verification failed:\n- ${findings.join("\n- ")}`);
  }

  return {
    ok: true,
    userCount,
    buckets: buckets.map((b) => ({ id: b.id, public: b.public })),
  };
}

export async function verifyRestoredStorageObjects(manifest, { fetchObject }) {
  const objects = Array.isArray(manifest?.objects) ? manifest.objects : [];
  for (const item of objects) {
    const bytes = Buffer.from(await fetchObject(item.bucket, item.path));
    if (bytes.length !== item.sizeBytes) {
      throw new Error(
        `Storage restore byte-length mismatch for ${item.bucket}/${item.path}: expected ${item.sizeBytes}, got ${bytes.length}`,
      );
    }
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== item.sha256) {
      throw new Error(
        `Storage restore SHA-256 mismatch for ${item.bucket}/${item.path}: expected ${item.sha256}, got ${actualSha}`,
      );
    }
  }
  return { verifiedObjects: objects.length };
}

export async function verifyRestoreBundle({
  bundleDir,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  if (!bundleDir) throw new Error("bundleDir is required");
  const manifestPath = path.join(bundleDir, "bundle-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  for (const part of [manifest.postgresArchive, manifest.storageArchive, manifest.authConfig]) {
    const fullPath = path.join(bundleDir, part.filename);
    const actualSha = createHash("sha256").update(readFileSync(fullPath)).digest("hex");
    if (actualSha !== part.sha256) {
      throw new Error(
        `Bundle digest mismatch for ${part.filename}: expected ${part.sha256}, got ${actualSha}`,
      );
    }
  }

  const identityFile = String(env.BACKUP_AGE_IDENTITY ?? "").trim();
  if (identityFile) {
    const stageDir = mkdtempSync(path.join(tmpdir(), "mindspool-restore-toc-"));
    try {
      const decryptedDump = path.join(stageDir, "postgres.dump");
      const dec = spawnSync(
        "age",
        [
          "--decrypt",
          "--identity",
          identityFile,
          "--output",
          decryptedDump,
          path.join(bundleDir, manifest.postgresArchive.filename),
        ],
        { encoding: "utf8", env },
      );
      if (dec.status !== 0)
        throw new Error(`age decrypt failed: ${dec.stderr || dec.error?.message}`);
      const toc = spawnSync("pg_restore", ["--list", decryptedDump], { encoding: "utf8", env });
      if (toc.status !== 0)
        throw new Error(`pg_restore --list failed: ${toc.stderr || toc.error?.message}`);
      for (const schemaName of ["auth", "public", "storage"]) {
        if (
          !toc.stdout.includes(`SCHEMA - ${schemaName}`) &&
          !toc.stdout.includes(` ${schemaName} `)
        ) {
          throw new Error(`Archive TOC does not list expected schema ${schemaName}`);
        }
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }

  const restoreDbUrl = String(env.ISOLATED_RESTORE_DB_URL ?? "").trim();
  const restoreSupabaseUrl = String(env.ISOLATED_RESTORE_SUPABASE_URL ?? "").trim();
  const restoreServiceKey = String(env.ISOLATED_RESTORE_SERVICE_ROLE_KEY ?? "").trim();
  assertIsolatedTarget(restoreDbUrl);
  assertIsolatedTarget(restoreSupabaseUrl);

  const { Client } = await import("pg");
  const client = new Client({ connectionString: restoreDbUrl });
  await client.connect();
  let catalogSummary;
  try {
    catalogSummary = await verifyIsolatedRestoreCatalog(
      (sql, params) => client.query(sql, params),
      {
        minUsers: Number(env.RESTORE_MIN_USERS ?? 1),
        minMigrations: Number(env.RESTORE_MIN_MIGRATIONS ?? 0),
      },
    );
  } finally {
    await client.end();
  }

  if (!restoreServiceKey) {
    throw new Error("ISOLATED_RESTORE_SERVICE_ROLE_KEY is required for Storage byte verification");
  }

  const storageSummary = await verifyRestoredStorageObjects(manifest, {
    fetchObject: async (bucket, objectPath) => {
      const encoded = objectPath.split("/").map(encodeURIComponent).join("/");
      const res = await fetchImpl(
        `${new URL(restoreSupabaseUrl).origin}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${encoded}`,
        {
          headers: {
            apikey: restoreServiceKey,
            Authorization: `Bearer ${restoreServiceKey}`,
          },
        },
      );
      if (!res.ok) {
        throw new Error(
          `Failed reading restored object ${bucket}/${objectPath} (status=${res.status})`,
        );
      }
      return Buffer.from(await res.arrayBuffer());
    },
  });

  return { manifest, catalogSummary, storageSummary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundleDir = process.argv[2];
  verifyRestoreBundle({ bundleDir })
    .then(({ catalogSummary, storageSummary }) => {
      process.stdout.write(
        `Isolated Supabase restore verified: ${catalogSummary.userCount} users, ${catalogSummary.buckets.length} buckets, ${storageSummary.verifiedObjects} Storage objects.\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(
        `Supabase restore verification failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
