import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const owner = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const banned = "00000000-0000-4000-8000-000000000003";
const request = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (n: number) => n.toString(16).padStart(64, "0");

let db: PGlite;

async function enableInvitations() {
  await db.exec(`
    INSERT INTO public.server_feature_flags(name,enabled)
    VALUES ('shared_communities_v1',true),('shared_community_invitations_v1',true)
    ON CONFLICT (name) DO UPDATE SET enabled=true;
  `);
}

async function createInvitation(options: {
  target?: string | null;
  uses?: number;
  expiry?: string;
  requestId?: string;
  tokenHash?: string;
  expiresInDays?: number;
} = {}) {
  const requestFingerprint = createHash("sha256").update(JSON.stringify({
    communityId: "circle-a",
    targetUserId: options.target ?? null,
    maxUses: options.uses ?? 1,
    expiresInDays: options.expiresInDays ?? 7,
  }), "utf8").digest("hex");
  return db.query<{
    invitation_id: string;
    expires_at: string;
    max_uses: number;
    use_count: number;
    revoked_at: string | null;
  }>(
    `SELECT * FROM public.create_community_invitation_v1($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      "circle-a",
      owner,
      options.tokenHash ?? hash(1),
      options.target ?? null,
      options.uses ?? 1,
      options.expiry ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      options.requestId ?? request(1),
      requestFingerprint,
    ],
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
    CREATE TABLE public.server_feature_flags (name text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false);
    CREATE TABLE public.communities (
      id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '',
      icon text, image text, weekly_goal text, member_count integer NOT NULL DEFAULT 0,
      created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      privacy text NOT NULL DEFAULT 'public', category text,
      tags text[] NOT NULL DEFAULT '{}'::text[], language text, location text,
      allow_mature boolean NOT NULL DEFAULT false, is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz,
      cover_image text, charter_mission text, charter_scope text
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL, membership_status text NOT NULL DEFAULT 'active',
      joined_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (community_id,user_id)
    );
    CREATE TABLE public.community_member_bans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      revoked_at timestamptz, expires_at timestamptz
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.communities(id,name,member_count,created_by)
      VALUES ('circle-a','Invitation contract',1,'00000000-0000-4000-8000-000000000001');
    INSERT INTO public.community_members(community_id,user_id,role,membership_status)
      VALUES ('circle-a','00000000-0000-4000-8000-000000000001','steward','active');
    CREATE OR REPLACE FUNCTION public.can_manage_community_members_v1(
      p_community_id text,p_actor_id uuid,p_capability text
    ) RETURNS boolean LANGUAGE sql STABLE AS $fn$
      SELECT p_capability = 'membership_approval' AND EXISTS (
        SELECT 1 FROM public.community_members
        WHERE community_id=p_community_id AND user_id=p_actor_id
          AND role='steward' AND membership_status='active'
      )
    $fn$;
  `);
  await db.exec(await readFile("supabase/migrations/20261222200000_circle_invitation_lifecycle_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    UPDATE public.server_feature_flags SET enabled=false;
    DELETE FROM public.community_invitation_audit;
    DELETE FROM public.community_invitation_acceptances;
    DELETE FROM public.community_invitations;
    DELETE FROM public.community_member_bans;
    DELETE FROM public.community_members WHERE user_id <> '00000000-0000-4000-8000-000000000001';
    UPDATE public.community_members SET membership_status='active' WHERE user_id='00000000-0000-4000-8000-000000000001';
    UPDATE public.communities SET privacy='public',member_count=1 WHERE id='circle-a';
  `);
});

afterAll(async () => { await db?.close(); });

describe("Circle invitation lifecycle migration", () => {
  it("creates the schema fail-closed and exposes only service-role RPC access", async () => {
    const flags = await db.query<{ name: string; enabled: boolean }>(
      "SELECT name,enabled FROM public.server_feature_flags ORDER BY name",
    );
    expect(flags.rows).toEqual([{ name: "shared_community_invitations_v1", enabled: false }]);

    const privileges = await db.query<{
      anon_read: boolean; authenticated_read: boolean; service_read: boolean;
      service_create_rpc: boolean; anon_create_rpc: boolean;
    }>(`
      SELECT
        has_table_privilege('anon','public.community_invitations','SELECT') AS anon_read,
        has_table_privilege('authenticated','public.community_invitations','SELECT') AS authenticated_read,
        has_table_privilege('service_role','public.community_invitations','SELECT') AS service_read,
        has_function_privilege('service_role','public.create_community_invitation_v1(text,uuid,text,uuid,integer,timestamp with time zone,uuid,text)','EXECUTE') AS service_create_rpc,
        has_function_privilege('anon','public.create_community_invitation_v1(text,uuid,text,uuid,integer,timestamp with time zone,uuid,text)','EXECUTE') AS anon_create_rpc
    `);
    expect(privileges.rows[0]).toEqual({
      anon_read: false, authenticated_read: false, service_read: false,
      service_create_rpc: true, anon_create_rpc: false,
    });
  });

  it("requires both database release flags before private Circle creation or invitation writes", async () => {
    await expect(db.query(
      `SELECT public.create_community_v1('private-1',$1,'Private Circle','Members only',NULL,NULL,NULL,'private',NULL,'{}',NULL,NULL,false)`,
      [owner],
    )).rejects.toMatchObject({ code: "42501" });

    await enableInvitations();
    const created = await db.query<{ result: unknown }>(
      `SELECT public.create_community_v1('private-1',$1,'Private Circle','Members only',NULL,NULL,NULL,'private',NULL,'{}',NULL,NULL,false) AS result`,
      [owner],
    );
    expect(created.rows[0].result).toMatchObject({ id: "private-1", privacy: "private" });

    await db.exec("UPDATE public.server_feature_flags SET enabled=false WHERE name='shared_community_invitations_v1'");
    await expect(createInvitation()).rejects.toMatchObject({ code: "42501" });
  });

  it("creates bounded invitations, stores only hashes, and enforces idempotency", async () => {
    await enableInvitations();
    const created = await createInvitation({ uses: 3 });
    expect(created.rows[0]).toMatchObject({ max_uses: 3, use_count: 0, revoked_at: null });
    const stored = await db.query<{ token_hash: string }>(
      "SELECT token_hash FROM public.community_invitations WHERE id=$1",
      [created.rows[0].invitation_id],
    );
    expect(stored.rows[0].token_hash).toBe(hash(1));

    const replay = await createInvitation({ uses: 3 });
    expect(replay.rows[0].invitation_id).toBe(created.rows[0].invitation_id);
    await expect(createInvitation({ uses: 2 })).rejects.toMatchObject({ code: "23505" });
    await expect(createInvitation({ uses: 3, expiresInDays: 8 })).rejects.toMatchObject({ code: "23505" });
    await expect(createInvitation({ target: member, uses: 2, requestId: request(2), tokenHash: hash(2) }))
      .rejects.toMatchObject({ code: "22023" });
  });

  it("restricts target-bound previews to the intended account", async () => {
    await enableInvitations();
    await createInvitation({ target: member, requestId: request(3), tokenHash: hash(3) });
    const anonymous = await db.query("SELECT * FROM public.preview_community_invitation_v1('circle-a',$1,NULL)", [hash(3)]);
    const wrongAccount = await db.query("SELECT * FROM public.preview_community_invitation_v1('circle-a',$1,$2)", [hash(3), banned]);
    const intendedAccount = await db.query("SELECT * FROM public.preview_community_invitation_v1('circle-a',$1,$2)", [hash(3), member]);
    expect(anonymous.rows).toHaveLength(0);
    expect(wrongAccount.rows).toHaveLength(0);
    expect(intendedAccount.rows).toHaveLength(1);
  });

  it("accepts a pending member atomically, increments use count, and replays safely", async () => {
    await enableInvitations();
    await db.query(
      "INSERT INTO public.community_members(community_id,user_id,role,membership_status) VALUES ('circle-a',$1,'contributor','pending')",
      [member],
    );
    const invitation = await createInvitation({ tokenHash: hash(4), requestId: request(4) });
    const accepted = await db.query<{ status: string }>(
      "SELECT public.accept_community_invitation_v1('circle-a',$1,$2,$3) AS status",
      [member, hash(4), request(5)],
    );
    const replay = await db.query<{ status: string }>(
      "SELECT public.accept_community_invitation_v1('circle-a',$1,$2,$3) AS status",
      [member, hash(4), request(5)],
    );
    expect(accepted.rows[0].status).toBe("active");
    expect(replay.rows[0].status).toBe("active");

    const membership = await db.query<{ membership_status: string }>(
      "SELECT membership_status FROM public.community_members WHERE community_id='circle-a' AND user_id=$1",
      [member],
    );
    expect(membership.rows[0].membership_status).toBe("active");
    const uses = await db.query<{ use_count: number; member_count: number }>(`
      SELECT invitation.use_count,circle.member_count
      FROM public.community_invitations AS invitation
      JOIN public.communities AS circle ON circle.id=invitation.community_id
      WHERE invitation.id=$1
    `, [invitation.rows[0].invitation_id]);
    expect(uses.rows[0]).toEqual({ use_count: 1, member_count: 2 });
    const audit = await db.query<{ action: string }>(
      "SELECT action FROM public.community_invitation_audit WHERE invitation_id=$1 ORDER BY created_at",
      [invitation.rows[0].invitation_id],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(["invitation_created", "invitation_accepted"]);
  });

  it("rejects banned users and does not preview revoked or expired links", async () => {
    await enableInvitations();
    await db.query(
      "INSERT INTO public.community_member_bans(community_id,user_id,expires_at) VALUES ('circle-a',$1,NULL)",
      [banned],
    );
    await createInvitation({ tokenHash: hash(5), requestId: request(6) });
    const bannedResult = await db.query<{ status: string }>(
      "SELECT public.accept_community_invitation_v1('circle-a',$1,$2,$3) AS status",
      [banned, hash(5), request(7)],
    );
    expect(bannedResult.rows[0].status).toBe("banned");

    const expiring = await createInvitation({ tokenHash: hash(6), requestId: request(8) });
    await db.query("UPDATE public.community_invitations SET created_at=now()-interval '2 seconds', expires_at=now()-interval '1 second' WHERE id=$1", [expiring.rows[0].invitation_id]);
    const expiredPreview = await db.query("SELECT * FROM public.preview_community_invitation_v1('circle-a',$1,NULL)", [hash(6)]);
    expect(expiredPreview.rows).toHaveLength(0);

    const revoked = await createInvitation({ tokenHash: hash(7), requestId: request(9) });
    await db.query("SELECT public.revoke_community_invitation_v1('circle-a',$1,$2,$3)", [owner, revoked.rows[0].invitation_id, request(10)]);
    const revokedPreview = await db.query("SELECT * FROM public.preview_community_invitation_v1('circle-a',$1,NULL)", [hash(7)]);
    expect(revokedPreview.rows).toHaveLength(0);
  });
});
