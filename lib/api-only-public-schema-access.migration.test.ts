import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE ROLE authenticator NOINHERIT;
    CREATE ROLE supabase_realtime_admin;
    CREATE SCHEMA auth;
    CREATE SCHEMA storage;
    CREATE SCHEMA realtime;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA realtime TO supabase_realtime_admin;

    CREATE TABLE public.existing_records(id bigint PRIMARY KEY);
    CREATE TABLE public.column_only_records(id bigint PRIMARY KEY);
    CREATE TABLE public.trigger_records(id integer PRIMARY KEY, updated_at timestamptz NOT NULL);
    INSERT INTO public.trigger_records VALUES (1, '2000-01-01T00:00:00Z');
    CREATE FUNCTION public.touch_trigger_record() RETURNS trigger
      LANGUAGE plpgsql AS $body$
      BEGIN
        NEW.updated_at := now();
        RETURN NEW;
      END;
      $body$;
    CREATE TRIGGER trigger_records_touch BEFORE UPDATE ON public.trigger_records
      FOR EACH ROW EXECUTE FUNCTION public.touch_trigger_record();
    CREATE VIEW public.column_only_view AS SELECT id FROM public.column_only_records;
    CREATE SEQUENCE public.existing_records_seq;
    CREATE FUNCTION public.existing_rpc() RETURNS integer
      LANGUAGE sql IMMUTABLE AS 'SELECT 7';

    GRANT USAGE ON SCHEMA public TO PUBLIC;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL PRIVILEGES ON public.existing_records TO anon, authenticated;
    GRANT SELECT (id), UPDATE (id) ON public.column_only_records TO anon, authenticated;
    GRANT SELECT (id) ON public.column_only_view TO anon, authenticated;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
  `);
  await db.exec(await readFile(
    "supabase/migrations/20261214080000_api_only_public_schema_access_reassertion.sql",
    "utf8",
  ));
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe("API-only public object ACL reassertion", () => {
  it("preserves Supabase schema usage while removing browser table, sequence, and column access", async () => {
    const result = await db.query(`
      SELECT
        has_schema_privilege('anon', 'public', 'USAGE') AS anon_schema,
        has_schema_privilege('authenticated', 'public', 'USAGE') AS authenticated_schema,
        has_schema_privilege('service_role', 'public', 'USAGE') AS service_schema,
        has_schema_privilege('authenticator', 'public', 'USAGE') AS authenticator_schema,
        has_table_privilege('anon', 'public.existing_records', 'SELECT,INSERT,UPDATE,DELETE') AS anon_table,
        has_table_privilege('authenticated', 'public.existing_records', 'SELECT,INSERT,UPDATE,DELETE') AS authenticated_table,
        has_table_privilege('service_role', 'public.existing_records', 'SELECT,INSERT,UPDATE,DELETE') AS service_table,
        has_column_privilege('anon', 'public.column_only_records', 'id', 'SELECT') AS anon_column,
        has_column_privilege('authenticated', 'public.column_only_records', 'id', 'UPDATE') AS authenticated_column,
        has_column_privilege('anon', 'public.column_only_view', 'id', 'SELECT') AS anon_view_column,
        has_sequence_privilege('anon', 'public.existing_records_seq', 'USAGE,SELECT,UPDATE') AS anon_sequence,
        has_sequence_privilege('authenticated', 'public.existing_records_seq', 'USAGE,SELECT,UPDATE') AS authenticated_sequence,
        has_sequence_privilege('service_role', 'public.existing_records_seq', 'USAGE,SELECT,UPDATE') AS service_sequence,
        has_function_privilege('anon', 'public.existing_rpc()', 'EXECUTE') AS anon_rpc,
        has_function_privilege('authenticated', 'public.existing_rpc()', 'EXECUTE') AS authenticated_rpc,
        has_function_privilege('service_role', 'public.existing_rpc()', 'EXECUTE') AS service_rpc
    `);
    expect(result.rows).toEqual([{
      anon_schema: true,
      authenticated_schema: true,
      service_schema: true,
      authenticator_schema: true,
      anon_table: false,
      authenticated_table: false,
      service_table: true,
      anon_column: false,
      authenticated_column: false,
      anon_view_column: false,
      anon_sequence: false,
      authenticated_sequence: false,
      service_sequence: true,
      anon_rpc: false,
      authenticated_rpc: false,
      service_rpc: true,
    }]);
  });

  it("does not alter Auth or Storage schema access", async () => {
    const result = await db.query(`
      SELECT
        has_schema_privilege('anon', 'auth', 'USAGE') AS anon_auth_schema,
        has_schema_privilege('authenticated', 'auth', 'USAGE') AS authenticated_auth_schema,
        has_schema_privilege('service_role', 'auth', 'USAGE') AS service_auth_schema,
        has_schema_privilege('anon', 'storage', 'USAGE') AS anon_storage_schema,
        has_schema_privilege('authenticated', 'storage', 'USAGE') AS authenticated_storage_schema,
        has_schema_privilege('service_role', 'storage', 'USAGE') AS service_storage_schema,
        has_schema_privilege('supabase_realtime_admin', 'realtime', 'USAGE') AS realtime_admin_schema
    `);
    expect(result.rows).toEqual([{
      anon_auth_schema: true,
      authenticated_auth_schema: true,
      service_auth_schema: true,
      anon_storage_schema: true,
      authenticated_storage_schema: true,
      service_storage_schema: true,
      realtime_admin_schema: true,
    }]);
  });

  it("keeps pre-existing triggers working after callers lose direct function EXECUTE", async () => {
    const before = await db.query(`
      SELECT has_function_privilege('anon', 'public.touch_trigger_record()', 'EXECUTE') AS anon_execute
    `);
    expect(before.rows).toEqual([{ anon_execute: false }]);

    // A table writer can still fire an already-installed trigger without
    // receiving direct EXECUTE on its trigger helper function.
    await db.exec(`
      GRANT UPDATE ON public.trigger_records TO anon;
      SET ROLE anon;
      UPDATE public.trigger_records SET updated_at = '1999-01-01T00:00:00Z';
      RESET ROLE;
    `);
    const result = await db.query(`
      SELECT updated_at > '2020-01-01T00:00:00Z'::timestamptz AS trigger_fired
      FROM public.trigger_records
      WHERE id = 1
    `);
    expect(result.rows).toEqual([{ trigger_fired: true }]);
  });

  it("denies future postgres-owned table/sequence access to browser roles and requires explicit RPC grants", async () => {
    await db.exec(`
      CREATE TABLE public.future_records(id bigint PRIMARY KEY);
      CREATE SEQUENCE public.future_records_seq;
      CREATE FUNCTION public.future_records_rpc() RETURNS integer
        LANGUAGE sql IMMUTABLE AS 'SELECT 11';
    `);
    const result = await db.query(`
      SELECT
        has_table_privilege('anon', 'public.future_records', 'SELECT,INSERT,UPDATE,DELETE') AS anon_table,
        has_table_privilege('authenticated', 'public.future_records', 'SELECT,INSERT,UPDATE,DELETE') AS authenticated_table,
        has_table_privilege('service_role', 'public.future_records', 'SELECT,INSERT,UPDATE,DELETE') AS service_table,
        has_sequence_privilege('anon', 'public.future_records_seq', 'USAGE,SELECT,UPDATE') AS anon_sequence,
        has_sequence_privilege('authenticated', 'public.future_records_seq', 'USAGE,SELECT,UPDATE') AS authenticated_sequence,
        has_sequence_privilege('service_role', 'public.future_records_seq', 'USAGE,SELECT') AS service_sequence,
        has_function_privilege('anon', 'public.future_records_rpc()', 'EXECUTE') AS anon_rpc,
        has_function_privilege('authenticated', 'public.future_records_rpc()', 'EXECUTE') AS authenticated_rpc,
        has_function_privilege('service_role', 'public.future_records_rpc()', 'EXECUTE') AS service_rpc
    `);
    expect(result.rows).toEqual([{
      anon_table: false,
      authenticated_table: false,
      service_table: true,
      anon_sequence: false,
      authenticated_sequence: false,
      service_sequence: true,
      anon_rpc: false,
      authenticated_rpc: false,
      service_rpc: false,
    }]);
  });
});
