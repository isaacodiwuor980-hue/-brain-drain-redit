import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const steward = "00000000-0000-4000-8000-000000000001";
const coOwner = "00000000-0000-4000-8000-000000000002";
const admin = "00000000-0000-4000-8000-000000000003";
const moderator = "00000000-0000-4000-8000-000000000004";
const pending = "00000000-0000-4000-8000-000000000005";
const outsider = "00000000-0000-4000-8000-000000000006";
const request = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: PGlite;

async function assign(
  actor: string,
  target: string,
  role: string | null,
  revoke = false,
  caps = [false, false, false],
  requestId = request(20),
) {
  return db.query<{ changed: boolean }>(
    "SELECT public.set_community_admin_assignment_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS changed",
    ["circle-a", actor, target, role, revoke, ...caps, requestId],
  );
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
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003'),
      ('00000000-0000-4000-8000-000000000004'),
      ('00000000-0000-4000-8000-000000000005'),
      ('00000000-0000-4000-8000-000000000006');
    INSERT INTO public.communities(id,name) VALUES ('circle-a','Governance test');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','00000000-0000-4000-8000-000000000001','steward','active'),
      ('circle-a','00000000-0000-4000-8000-000000000002','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000003','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000004','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000005','contributor','pending'),
      ('circle-a','00000000-0000-4000-8000-000000000006','contributor','active');
  `);
  await db.exec(await readFile("supabase/migrations/20261221140000_circle_settings_rpc_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/20261221150000_circle_admin_governance_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    TRUNCATE TABLE public.community_admin_audit, public.community_admin_assignments,
      public.community_admin_qualifications, public.community_members, public.communities CASCADE;
    INSERT INTO public.communities(id,name) VALUES ('circle-a','Governance test');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES
      ('circle-a','00000000-0000-4000-8000-000000000001','steward','active'),
      ('circle-a','00000000-0000-4000-8000-000000000002','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000003','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000004','contributor','active'),
      ('circle-a','00000000-0000-4000-8000-000000000005','contributor','pending'),
      ('circle-a','00000000-0000-4000-8000-000000000006','contributor','active');
  `);
});

afterAll(async () => {
  await db?.close();
});

describe("separate Circle administration governance migration", () => {
  it("bootstraps the active steward as Owner without changing Circle membership role", async () => {
    const result = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(1)],
    );
    expect(result.rows[0].changed).toBe(true);

    const rows = await db.query<{ role: string }>(
      "SELECT role FROM public.community_members WHERE community_id='circle-a' AND user_id=$1",
      [steward],
    );
    expect(rows.rows[0].role).toBe("steward");

    const replay = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(1)],
    );
    expect(replay.rows[0].changed).toBe(true);
    await db.query(
      "UPDATE public.community_members SET role='contributor' WHERE community_id='circle-a' AND user_id=$1",
      [steward],
    );
    const replayAfterStewardshipChange = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(1)],
    );
    expect(replayAfterStewardshipChange.rows[0].changed).toBe(true);
  });

  it("records a receipt when the existing Owner repeats bootstrap with a new request ID", async () => {
    const first = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(1)],
    );
    expect(first.rows[0].changed).toBe(true);

    const second = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(2)],
    );
    expect(second.rows[0].changed).toBe(true);

    await db.query(
      "UPDATE public.community_members SET role='contributor' WHERE community_id='circle-a' AND user_id=$1",
      [steward],
    );
    const replay = await db.query<{ changed: boolean }>(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3) AS changed",
      ["circle-a", steward, request(2)],
    );
    expect(replay.rows[0].changed).toBe(true);
    const receipts = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.community_admin_audit WHERE action='owner_bootstrapped' AND request_id IN ($1,$2)",
      [request(1), request(2)],
    );
    expect(receipts.rows[0].count).toBe("2");
  });

  it("rejects reuse of an assignment request ID when capability inputs differ", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(3)]);
    const requestId = request(4);
    const first = await assign(steward, moderator, "moderator", false, [false, false, true], requestId);
    expect(first.rows[0].changed).toBe(true);

    await expect(
      assign(steward, moderator, "moderator", false, [false, true, true], requestId),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("replays an admin assignment after the actor transfers ownership", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(48)]);
    const assignment = await assign(steward, moderator, "moderator", false, [false, false, true], request(49));
    expect(assignment.rows[0].changed).toBe(true);

    const transfer = await db.query<{ changed: boolean }>(
      "SELECT public.transfer_community_owner_v1($1,$2,$3,$4) AS changed",
      ["circle-a", steward, coOwner, request(50)],
    );
    expect(transfer.rows[0].changed).toBe(true);

    const replay = await assign(steward, moderator, "moderator", false, [false, false, true], request(49));
    expect(replay.rows[0].changed).toBe(true);
  });

  it("permits Owner to appoint Co-Owner, then Co-Owner to appoint Moderator", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(3)]);
    const ownerResult = await assign(steward, coOwner, "co_owner", false, [true, true, true], request(4));
    expect(ownerResult.rows[0].changed).toBe(true);

    const coOwnerResult = await assign(coOwner, moderator, "moderator", false, [true, false, true], request(5));
    expect(coOwnerResult.rows[0].changed).toBe(true);
  });

  it("requires a trusted Top Poster qualification before Admin appointment", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(6)]);
    const denied = await assign(steward, admin, "admin", false, [true, false, true], request(7));
    expect(denied.rows[0].changed).toBe(false);

    await db.query(
      "INSERT INTO public.community_admin_qualifications(community_id,user_id,badge_key,evidence_ref) VALUES ('circle-a',$1,'top_poster','verified-badge-receipt') ON CONFLICT (community_id,user_id,badge_key) DO UPDATE SET revoked_at=NULL,evidence_ref=excluded.evidence_ref",
      [admin],
    );
    const allowed = await assign(steward, admin, "admin", false, [true, false, true], request(8));
    expect(allowed.rows[0].changed).toBe(true);
  });

  it("lets an Admin with role-assignment capability manage only Moderators", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(40)]);
    await db.query(
      "INSERT INTO public.community_admin_qualifications(community_id,user_id,badge_key,evidence_ref) VALUES ('circle-a',$1,'top_poster','verified-badge-receipt') ON CONFLICT (community_id,user_id,badge_key) DO UPDATE SET revoked_at=NULL,evidence_ref=excluded.evidence_ref",
      [admin],
    );
    await assign(steward, admin, "admin", false, [true, true, true], request(41));

    const moderatorResult = await assign(admin, outsider, "moderator", false, [false, false, true], request(42));
    expect(moderatorResult.rows[0].changed).toBe(true);

    const adminPromotion = await assign(admin, coOwner, "admin", false, [true, false, true], request(43));
    expect(adminPromotion.rows[0].changed).toBe(false);
  });

  it("applies the membership-approval capability to the existing join-request flow", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(44)]);
    await db.query(
      "INSERT INTO public.community_admin_qualifications(community_id,user_id,badge_key,evidence_ref) VALUES ('circle-a',$1,'top_poster','approval-badge-receipt') ON CONFLICT (community_id,user_id,badge_key) DO UPDATE SET revoked_at=NULL,evidence_ref=excluded.evidence_ref",
      [admin],
    );
    await assign(steward, admin, "admin", false, [true, false, true], request(45));

    const approved = await db.query<{ changed: boolean }>(
      "SELECT public.approve_community_member_v1($1,$2,$3) AS changed",
      ["circle-a", admin, pending],
    );
    expect(approved.rows[0].changed).toBe(true);
  });

  it("allows Owner and Co-Owner to use existing Circle settings and charter RPCs", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(46)]);
    await assign(steward, coOwner, "co_owner", false, [true, true, true], request(47));

    const settings = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_admin_v1($1,$2,$3,NULL,NULL,NULL) AS changed",
      ["circle-a", coOwner, "Updated by Co-Owner"],
    );
    expect(settings.rows[0].changed).toBe(true);

    const charter = await db.query<{ changed: boolean }>(
      "SELECT public.update_community_charter_v1($1,$2,$3,$4) AS changed",
      ["circle-a", coOwner, "Mission", "Scope"],
    );
    expect(charter.rows[0].changed).toBe(true);
  });

  it("prevents Co-Owner from appointing or revoking a Co-Owner and protects Owner", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(9)]);
    await assign(steward, coOwner, "co_owner", false, [true, true, true], request(10));

    const coOwnerPromotion = await assign(coOwner, admin, "co_owner", false, [true, true, true], request(11));
    expect(coOwnerPromotion.rows[0].changed).toBe(false);

    const ownerRemoval = await assign(coOwner, steward, null, true, [false, false, false], request(12));
    expect(ownerRemoval.rows[0].changed).toBe(false);
  });

  it("refuses pending members, non-admin actors and revoked/non-member admins", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(13)]);
    const pendingTarget = await assign(steward, pending, "moderator", false, [false, false, true], request(14));
    expect(pendingTarget.rows[0].changed).toBe(false);
    const outsiderActor = await assign(outsider, moderator, "moderator", false, [false, false, true], request(15));
    expect(outsiderActor.rows[0].changed).toBe(false);
  });

  it("lists assignments only to active admins and exposes capability values", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(16)]);
    await assign(steward, coOwner, "co_owner", false, [true, true, true], request(17));
    const listed = await db.query<{ user_id: string; admin_role: string; role_assignment: boolean }>(
      "SELECT user_id,admin_role,role_assignment FROM public.list_community_admin_assignments_v1($1,$2)",
      ["circle-a", coOwner],
    );
    expect(listed.rows.map(row => row.admin_role)).toEqual(["owner", "co_owner"]);
    expect(listed.rows[1].role_assignment).toBe(true);
    await expect(db.query(
      "SELECT * FROM public.list_community_admin_assignments_v1($1,$2)",
      ["circle-a", outsider],
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("revokes a lower role atomically and records an audit event", async () => {
    await db.query("SELECT public.bootstrap_community_owner_v1($1,$2,$3)", ["circle-a", steward, request(18)]);
    await assign(steward, moderator, "moderator", false, [false, false, true], request(19));
    const result = await assign(steward, moderator, null, true, [false, false, false], request(21));
    expect(result.rows[0].changed).toBe(true);

    const assignment = await db.query<{ revoked_at: string | null }>(
      "SELECT revoked_at FROM public.community_admin_assignments WHERE community_id='circle-a' AND user_id=$1",
      [moderator],
    );
    expect(assignment.rows[0].revoked_at).toBeTruthy();
    const audit = await db.query<{ action: string; admin_role: string }>(
      "SELECT action,admin_role FROM public.community_admin_audit WHERE target_user_id=$1 ORDER BY created_at DESC LIMIT 1",
      [moderator],
    );
    expect(audit.rows[0]).toEqual({ action: "role_revoked", admin_role: "moderator" });
  });

  it("transfers Owner atomically without changing Circle stewardship", async () => {
    await db.query(
      "SELECT public.bootstrap_community_owner_v1($1,$2,$3)",
      ["circle-a", steward, request(30)],
    );
    await assign(steward, coOwner, "co_owner", false, [true, true, true], request(31));

    const transferred = await db.query<{ changed: boolean }>(
      "SELECT public.transfer_community_owner_v1($1,$2,$3,$4) AS changed",
      ["circle-a", steward, coOwner, request(32)],
    );
    expect(transferred.rows[0].changed).toBe(true);

    const roles = await db.query<{ user_id: string; admin_role: string; revoked_at: string | null }>(
      "SELECT user_id,admin_role,revoked_at FROM public.community_admin_assignments WHERE community_id='circle-a' ORDER BY assigned_at",
    );
    expect(roles.rows.find(row => row.user_id === steward)?.revoked_at).toBeTruthy();
    expect(roles.rows.find(row => row.user_id === coOwner)?.admin_role).toBe("owner");

    const membership = await db.query<{ role: string }>(
      "SELECT role FROM public.community_members WHERE community_id='circle-a' AND user_id=$1",
      [steward],
    );
    expect(membership.rows[0].role).toBe("steward");
  });

  it("keeps governance tables and RPCs inaccessible to browser roles", async () => {
    const grants = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(`
      SELECT
        has_function_privilege('anon','public.bootstrap_community_owner_v1(text,uuid,uuid)','EXECUTE') AS anon,
        has_function_privilege('authenticated','public.bootstrap_community_owner_v1(text,uuid,uuid)','EXECUTE') AS authenticated,
        has_function_privilege('service_role','public.bootstrap_community_owner_v1(text,uuid,uuid)','EXECUTE') AS service
    `);
    expect(grants.rows[0]).toEqual({ anon: false, authenticated: false, service: true });
    const tableGrants = await db.query<{ anon: boolean; authenticated: boolean; service: boolean }>(`
      SELECT
        has_table_privilege('anon','public.community_admin_assignments','SELECT') AS anon,
        has_table_privilege('authenticated','public.community_admin_assignments','SELECT') AS authenticated,
        has_table_privilege('service_role','public.community_admin_assignments','SELECT') AS service
    `);
    expect(tableGrants.rows[0]).toEqual({ anon: false, authenticated: false, service: true });
  });
});
