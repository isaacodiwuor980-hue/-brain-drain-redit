import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE FUNCTION public.save_brain_atomic(uuid,jsonb,jsonb)
      RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
    GRANT EXECUTE ON FUNCTION public.save_brain_atomic(uuid,jsonb,jsonb)
      TO PUBLIC, anon, authenticated, service_role;
  `);
  await db.exec(await readFile("supabase/migrations/0061_revoke_legacy_brain_snapshot_writer.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("legacy Brain snapshot writer revocation (disposable PGlite)", () => {
  it("revokes execution from every client/server role without dropping the RPC", async () => {
    const result = await db.query<{
      exists: boolean;
      publicExecute: boolean;
      anonExecute: boolean;
      authenticatedExecute: boolean;
      serviceExecute: boolean;
    }>(`
      SELECT
        to_regprocedure('public.save_brain_atomic(uuid,jsonb,jsonb)') IS NOT NULL AS exists,
        has_function_privilege('public','public.save_brain_atomic(uuid,jsonb,jsonb)','EXECUTE') AS "publicExecute",
        has_function_privilege('anon','public.save_brain_atomic(uuid,jsonb,jsonb)','EXECUTE') AS "anonExecute",
        has_function_privilege('authenticated','public.save_brain_atomic(uuid,jsonb,jsonb)','EXECUTE') AS "authenticatedExecute",
        has_function_privilege('service_role','public.save_brain_atomic(uuid,jsonb,jsonb)','EXECUTE') AS "serviceExecute"
    `);
    expect(result.rows[0]).toEqual({
      exists: true,
      publicExecute: false,
      anonExecute: false,
      authenticatedExecute: false,
      serviceExecute: false,
    });
  });
});
