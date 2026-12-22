import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const steward = "00000000-0000-4000-8000-000000000001";
const curator = "00000000-0000-4000-8000-000000000002";
const pending = "00000000-0000-4000-8000-000000000003";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.communities (
      id text PRIMARY KEY,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      tags text[] NOT NULL DEFAULT '{}'::text[],
      privacy text NOT NULL DEFAULT 'public',
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL,
      membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id,user_id)
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.communities(id,name) VALUES ('circle-a','Original');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','00000000-0000-4000-8000-000000000001','steward','active'),
      ('circle-a','00000000-0000-4000-8000-000000000002','curator','active'),
      ('circle-a','00000000-0000-4000-8000-000000000003','contributor','pending');
  `);
  await db.exec(await readFile("supabase/migrations/20261221140000_circle_settings_rpc_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/20261221150000_circle_admin_governance_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    TRUNCATE TABLE public.community_admin_audit, public.community_admin_assignments, public.community_admin_qualifications, public.community_members, public.communities CASCADE;
    INSERT INTO public.communities(id,name) VALUES ('circle-a','Original');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','00000000-0000-4000-8000-000000000001','steward','active'),
      ('circle-a','00000000-0000-4000-8000-000000000002','curator','active'),
      ('circle-a','00000000-0000-4000-8000-000000000003','contributor','pending');
  `);
});

afterAll(async () => {
  await db?.close();
});

describe("Circle settings RPC migration", () => {
  it("adds the timestamp prerequisite and allows only an active steward to update settings", async () => {
    const result = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_admin_v1($1,$2,$3,$4,$5,$6) AS changed",
      ["circle-a", steward, "New Circle", "New description", ["coding", "research"], "restricted"],
    );
    expect(result.rows[0].changed).toBe(true);

    const row = await db.query<{ name: string; description: string; tags: string[]; privacy: string; updated_at: string }>(
      "SELECT name,description,tags,privacy,updated_at FROM public.communities WHERE id='circle-a'",
    );
    expect(row.rows[0]).toMatchObject({
      name: "New Circle",
      description: "New description",
      tags: ["coding", "research"],
      privacy: "restricted",
    });
    expect(row.rows[0].updated_at).toBeTruthy();
  });

  it.each([
    ["curator", curator],
    ["pending member", pending],
  ])("refuses a %s even if they call the RPC directly", async (_label, actor) => {
    const result = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_admin_v1($1,$2,$3,NULL,NULL,NULL) AS changed",
      ["circle-a", actor, "Hijacked"],
    );
    expect(result.rows[0].changed).toBe(false);
    const row = await db.query<{ name: string }>("SELECT name FROM public.communities WHERE id='circle-a'");
    expect(row.rows[0].name).toBe("Original");
  });

  it("allows active Owner and Co-Owner assignments to update settings without changing membership roles", async () => {
    await db.query(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3)",
      ["circle-a", steward, "20000000-0000-4000-8000-000000000001"],
    );
    await db.query(
      `INSERT INTO public.community_admin_assignments
        (community_id,user_id,admin_role,membership_approval,role_assignment,content_moderation,assigned_by)
       VALUES ('circle-a',$1,'co_owner',true,true,true,$2)`,
      [curator, steward],
    );

    const owner = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_admin_v1($1,$2,$3,NULL,NULL,NULL) AS changed",
      ["circle-a", steward, "Owner update"],
    );
    const coOwner = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_admin_v1($1,$2,$3,NULL,NULL,NULL) AS changed",
      ["circle-a", curator, "Co-Owner update"],
    );
    expect(owner.rows[0].changed).toBe(true);
    expect(coOwner.rows[0].changed).toBe(true);

    const roles = await db.query<{ role: string }>(
      "SELECT role FROM public.community_members WHERE community_id='circle-a' AND user_id=$1",
      [curator],
    );
    expect(roles.rows[0].role).toBe("curator");
  });

  it("rejects unsupported tags, duplicate tags, private privacy and empty updates", async () => {
    const invalid = [
      ["circle-a", steward, null, null, ["not-curated"], null],
      ["circle-a", steward, null, null, ["coding", "coding"], null],
      ["circle-a", steward, null, null, null, "private"],
      ["circle-a", steward, null, null, null, null],
    ];
    for (const args of invalid) {
      await expect(db.query(
        "SELECT public.update_community_admin_v1($1,$2,$3,$4,$5,$6)",
        args,
      )).rejects.toBeDefined();
    }
  });

  it("does not grant the RPC to browser roles", async () => {
    const grants = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(`
      SELECT
        has_function_privilege('anon','public.update_community_admin_v1(text,uuid,text,text,text[],text)','EXECUTE') AS anon,
        has_function_privilege('authenticated','public.update_community_admin_v1(text,uuid,text,text,text[],text)','EXECUTE') AS authenticated,
        has_function_privilege('service_role','public.update_community_admin_v1(text,uuid,text,text,text[],text)','EXECUTE') AS service
    `);
    expect(grants.rows[0]).toEqual({ anon: false, authenticated: false, service: true });
  });
});
