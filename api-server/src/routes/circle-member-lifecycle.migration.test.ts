import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const steward = "00000000-0000-4000-8000-000000000001";
const moderator = "00000000-0000-4000-8000-000000000002";
const curator = "00000000-0000-4000-8000-000000000006";
const pending = "00000000-0000-4000-8000-000000000003";
const member = "00000000-0000-4000-8000-000000000004";
const outsider = "00000000-0000-4000-8000-000000000005";
const request = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: PGlite;

async function makeModerator() {
  await db.query(
    "SELECT public.bootstrap_community_owner_v1($1,$2,$3)",
    ["circle-a", steward, request(90)],
  );
  const assigned = await db.query<{ changed: boolean }>(
    "SELECT public.set_community_admin_assignment_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS changed",
    ["circle-a", steward, moderator, "moderator", false, false, false, true, request(91)],
  );
  expect(assigned.rows[0].changed).toBe(true);
}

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
      charter_mission text,
      charter_scope text,
      member_count integer NOT NULL DEFAULT 0,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL,
      membership_status text NOT NULL DEFAULT 'active',
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (community_id,user_id)
    );
    INSERT INTO auth.users(id) VALUES
      ('${steward}'),('${moderator}'),('${pending}'),('${member}'),('${outsider}'),('${curator}');
    INSERT INTO public.communities(id,name,member_count) VALUES ('circle-a','Lifecycle test',4);
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','${steward}','steward','active'),
      ('circle-a','${moderator}','contributor','active'),
      ('circle-a','${pending}','contributor','pending'),
      ('circle-a','${member}','contributor','active'),
      ('circle-a','${outsider}','contributor','active');
  `);
  await db.exec(await readFile("supabase/migrations/20261221140000_circle_settings_rpc_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/20261221150000_circle_admin_governance_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/20261222180000_circle_member_lifecycle_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/20261222190000_circle_moderation_read_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    INSERT INTO auth.users(id) VALUES
      ('${steward}'),('${moderator}'),('${pending}'),('${member}'),('${outsider}'),('${curator}')
    ON CONFLICT (id) DO NOTHING;
    TRUNCATE TABLE public.community_member_moderation_audit,
      public.community_member_bans,
      public.community_admin_audit,
      public.community_admin_assignments,
      public.community_admin_qualifications,
      public.community_members,
      public.communities CASCADE;
    INSERT INTO public.communities(id,name,member_count) VALUES ('circle-a','Lifecycle test',4);
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','${steward}','steward','active'),
      ('circle-a','${moderator}','contributor','active'),
      ('circle-a','${pending}','contributor','pending'),
      ('circle-a','${member}','contributor','active'),
      ('circle-a','${outsider}','contributor','active');
  `);
});

afterAll(async () => {
  await db?.close();
});

describe("Circle member lifecycle migration", () => {
  it("declines pending requests only with membership-approval authority and replays safely", async () => {
    await makeModerator();

    const denied = await db.query<{ changed: boolean }>(
      "SELECT public.decline_community_member_v1($1,$2,$3,$4) AS changed",
      ["circle-a", moderator, pending, request(1)],
    );
    expect(denied.rows[0].changed).toBe(false);

    await db.query(
      "INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES ('circle-a',$1,'curator','active')",
      [curator],
    );
    const curatorDeclined = await db.query<{ changed: boolean }>(
      "SELECT public.decline_community_member_v1($1,$2,$3,$4) AS changed",
      ["circle-a", curator, pending, request(2)],
    );
    expect(curatorDeclined.rows[0].changed).toBe(true);

    const replay = await db.query<{ changed: boolean }>(
      "SELECT public.decline_community_member_v1($1,$2,$3,$4) AS changed",
      ["circle-a", curator, pending, request(2)],
    );
    expect(replay.rows[0].changed).toBe(true);

    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const curatorBan = await db.query<{ changed: boolean }>(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6) AS changed",
      ["circle-a", curator, member, "spam", expiry, request(13)],
    );
    expect(curatorBan.rows[0].changed).toBe(false);

    const nullCapability = await db.query<{ allowed: boolean }>(
      "SELECT public.can_manage_community_members_v1($1,$2,NULL) AS allowed",
      ["circle-a", steward],
    );
    expect(nullCapability.rows[0].allowed).toBe(false);

    const curatorCannotModerate = await db.query<{ allowed: boolean }>(
      "SELECT public.can_manage_community_members_v1($1,$2,'content_moderation') AS allowed",
      ["circle-a", curator],
    );
    expect(curatorCannotModerate.rows[0].allowed).toBe(false);

    const remaining = await db.query(
      "SELECT 1 FROM public.community_members WHERE community_id='circle-a' AND user_id=$1",
      [pending],
    );
    expect(remaining.rows).toHaveLength(0);
  });

  it("removes ordinary members atomically, updates the count and protects stewards/admins", async () => {
    await makeModerator();

    const protectedSteward = await db.query<{ changed: boolean }>(
      "SELECT public.remove_community_member_v1($1,$2,$3,$4,$5) AS changed",
      ["circle-a", moderator, steward, "safety", request(3)],
    );
    expect(protectedSteward.rows[0].changed).toBe(false);

    const protectedAdmin = await db.query<{ changed: boolean }>(
      "SELECT public.remove_community_member_v1($1,$2,$3,$4,$5) AS changed",
      ["circle-a", steward, moderator, "safety", request(4)],
    );
    expect(protectedAdmin.rows[0].changed).toBe(false);

    const removed = await db.query<{ changed: boolean }>(
      "SELECT public.remove_community_member_v1($1,$2,$3,$4,$5) AS changed",
      ["circle-a", moderator, outsider, "repeated_disruption", request(5)],
    );
    expect(removed.rows[0].changed).toBe(true);

    const replay = await db.query<{ changed: boolean }>(
      "SELECT public.remove_community_member_v1($1,$2,$3,$4,$5) AS changed",
      ["circle-a", moderator, outsider, "repeated_disruption", request(5)],
    );
    expect(replay.rows[0].changed).toBe(true);

    const circle = await db.query<{ member_count: number }>(
      "SELECT member_count FROM public.communities WHERE id='circle-a'",
    );
    expect(circle.rows[0].member_count).toBe(3);
  });

  it("bans a member, blocks rejoin, and permits an audited unban", async () => {
    await makeModerator();
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const banned = await db.query<{ changed: boolean }>(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6) AS changed",
      ["circle-a", moderator, member, "spam", expiry, request(6)],
    );
    expect(banned.rows[0].changed).toBe(true);

    const replay = await db.query<{ changed: boolean }>(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6) AS changed",
      ["circle-a", moderator, member, "spam", expiry, request(6)],
    );
    expect(replay.rows[0].changed).toBe(true);

    await expect(db.query(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6)",
      ["circle-a", moderator, member, "harassment", expiry, request(6)],
    )).rejects.toMatchObject({ code: "23505" });

    const deniedJoin = await db.query<{ join_community_v1: string }>(
      "SELECT public.join_community_v1($1,$2)",
      ["circle-a", member],
    );
    expect(deniedJoin.rows[0].join_community_v1).toBe("banned");

    const unbanned = await db.query<{ changed: boolean }>(
      "SELECT public.unban_community_member_v1($1,$2,$3,$4) AS changed",
      ["circle-a", moderator, member, request(7)],
    );
    expect(unbanned.rows[0].changed).toBe(true);

    const unbanReplay = await db.query<{ changed: boolean }>(
      "SELECT public.unban_community_member_v1($1,$2,$3,$4) AS changed",
      ["circle-a", moderator, member, request(7)],
    );
    expect(unbanReplay.rows[0].changed).toBe(true);

    const allowedJoin = await db.query<{ join_community_v1: string }>(
      "SELECT public.join_community_v1($1,$2)",
      ["circle-a", member],
    );
    expect(allowedJoin.rows[0].join_community_v1).toBe("active");
  });

  it("expires timed bans on attempted rejoin without allowing a still-active ban", async () => {
    await makeModerator();
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6)",
      ["circle-a", moderator, member, "spam", expiry, request(8)],
    );
    await db.query(
      "UPDATE public.community_member_bans SET created_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE community_id='circle-a' AND user_id=$1",
      [member],
    );

    const allowedJoin = await db.query<{ join_community_v1: string }>(
      "SELECT public.join_community_v1($1,$2)",
      ["circle-a", member],
    );
    expect(allowedJoin.rows[0].join_community_v1).toBe("active");

    const ban = await db.query<{ revoked_at: string | null }>(
      "SELECT revoked_at FROM public.community_member_bans WHERE community_id='circle-a' AND user_id=$1",
      [member],
    );
    expect(ban.rows[0].revoked_at).not.toBeNull();
  });

  it("fails closed for missing reason codes and unauthorized actors", async () => {
    await makeModerator();

    const unauthorized = await db.query<{ changed: boolean }>(
      "SELECT public.remove_community_member_v1($1,$2,$3,$4,$5) AS changed",
      ["circle-a", outsider, member, "spam", request(9)],
    );
    expect(unauthorized.rows[0].changed).toBe(false);

    await expect(db.query(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6)",
      ["circle-a", moderator, member, null, null, request(10)],
    )).rejects.toMatchObject({ code: "22023" });
  });

  it("lists active bans and the moderation audit only for authorized moderators", async () => {
    await makeModerator();
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6)",
      ["circle-a", moderator, member, "spam", expiry, request(11)],
    );

    const bans = await db.query<{ user_id: string; reason_code: string }>(
      "SELECT user_id,reason_code FROM public.list_community_member_bans_v1($1,$2)",
      ["circle-a", moderator],
    );
    expect(bans.rows).toEqual([{ user_id: member, reason_code: "spam" }]);

    const audit = await db.query<{ action: string; target_user_id: string }>(
      "SELECT action,target_user_id FROM public.list_community_member_moderation_audit_v1($1,$2,$3)",
      ["circle-a", moderator, 20],
    );
    expect(audit.rows).toEqual([{ action: "member_banned", target_user_id: member }]);

    await expect(db.query(
      "SELECT * FROM public.list_community_member_bans_v1($1,$2)",
      ["circle-a", outsider],
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("does not block account erasure when a banned target deletes their account", async () => {
    await makeModerator();
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      "SELECT public.ban_community_member_v1($1,$2,$3,$4,$5,$6)",
      ["circle-a", moderator, member, "spam", expiry, request(12)],
    );

    await db.query("DELETE FROM auth.users WHERE id=$1", [member]);
    const audit = await db.query<{ target_user_id: string | null }>(
      "SELECT target_user_id FROM public.community_member_moderation_audit WHERE request_id=$1",
      [request(12)],
    );
    expect(audit.rows[0].target_user_id).toBeNull();

    const bans = await db.query(
      "SELECT 1 FROM public.community_member_bans WHERE community_id='circle-a' AND user_id=$1",
      [member],
    );
    expect(bans.rows).toHaveLength(0);
  });

  it("keeps moderation tables server-only and grants only the required RPCs", async () => {
    const privileges = await db.query<{
      anon_select: boolean;
      authenticated_select: boolean;
      service_select: boolean;
      service_insert: boolean;
      service_ban_exec: boolean;
      anon_ban_exec: boolean;
    }>(`
      SELECT
        has_table_privilege('anon','public.community_member_bans','SELECT') AS anon_select,
        has_table_privilege('authenticated','public.community_member_bans','SELECT') AS authenticated_select,
        has_table_privilege('service_role','public.community_member_bans','SELECT') AS service_select,
        has_table_privilege('service_role','public.community_member_bans','INSERT') AS service_insert,
        has_function_privilege('service_role','public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid)','EXECUTE') AS service_ban_exec,
        has_function_privilege('anon','public.ban_community_member_v1(text,uuid,uuid,text,timestamptz,uuid)','EXECUTE') AS anon_ban_exec
    `);
    expect(privileges.rows[0]).toEqual({
      anon_select: false,
      authenticated_select: false,
      service_select: true,
      service_insert: false,
      service_ban_exec: true,
      anon_ban_exec: false,
    });
  });
});
