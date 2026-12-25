import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const carol = "00000000-0000-4000-8000-000000000003";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      content text NOT NULL DEFAULT ''
    );
    CREATE TABLE public.user_follows (
      follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (follower_id, following_id)
    );
    CREATE TABLE public.user_blocks (
      blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE TABLE public.communities (
      id text PRIMARY KEY,
      name text NOT NULL
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'contributor',
      membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id, user_id)
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.communities(id, name) VALUES ('circle-1', 'Circle One'), ('circle-2', 'Circle Two');
    INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES
      ('circle-1', '00000000-0000-4000-8000-000000000001', 'steward', 'active'),
      ('circle-1', '00000000-0000-4000-8000-000000000002', 'contributor', 'active'),
      ('circle-2', '00000000-0000-4000-8000-000000000003', 'steward', 'active');
    INSERT INTO public.posts(id, user_id, content) VALUES ('post-1', '00000000-0000-4000-8000-000000000001', 'Alice insight');
  `);

  for (const file of [
    "supabase/proposals/0041_per_field_post_audience_v1.sql",
    "supabase/proposals/0042_phone_verification_v1.sql",
    "supabase/proposals/0043_circle_notification_outbox_v1.sql",
    "supabase/proposals/0044_server_xp_streaks_leaderboard_v1.sql",
    "supabase/proposals/0045_live_room_presence_consent_v1.sql",
    "supabase/proposals/0046_brain_branches_cas_merge_v1.sql",
  ]) {
    await db.exec(await readFile(file, "utf8"));
  }
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    DELETE FROM public.post_field_audiences_v1;
    DELETE FROM public.user_follows;
    DELETE FROM public.user_blocks;
    DELETE FROM public.phone_verifications_v1;
    DELETE FROM public.circle_notification_outbox_v1;
    DELETE FROM public.circle_notification_preferences_v1;
    DELETE FROM public.xp_events_v1;
    DELETE FROM public.circle_live_room_participants_v1;
    DELETE FROM public.circle_live_rooms_v1;
    DELETE FROM public.brain_branches_v1;
  `);
});

afterAll(async () => { await db?.close(); });

describe("Blocked work proposals I, J, K, M, N, O (0041-0046)", () => {
  it("revokes all direct client table access across 0041-0046", async () => {
    const tables = [
      "public.post_field_audiences_v1",
      "public.phone_verifications_v1",
      "public.circle_notification_outbox_v1",
      "public.xp_events_v1",
      "public.circle_live_rooms_v1",
      "public.brain_branches_v1",
    ];
    for (const table of tables) {
      const priv = await db.query<{ anon_sel: boolean; auth_sel: boolean; svc_sel: boolean }>(`
        SELECT
          has_table_privilege('anon', $1, 'SELECT') AS anon_sel,
          has_table_privilege('authenticated', $1, 'SELECT') AS auth_sel,
          has_table_privilege('service_role', $1, 'SELECT') AS svc_sel
      `, [table]);
      expect(priv.rows[0], table).toEqual({ anon_sel: false, auth_sel: false, svc_sel: false });
    }
  });

  it("Proposal I (0041): enforces per-field audiences across author, followers, circle members, and public", async () => {
    await expect(db.query(
      "SELECT public.set_post_field_audience_v1('post-1',$1,'evidence','only_me',NULL)",
      [bob],
    )).rejects.toMatchObject({ code: "42501" });

    await db.query("SELECT public.set_post_field_audience_v1('post-1',$1,'evidence','followers',NULL)", [alice]);
    await db.query("SELECT public.set_post_field_audience_v1('post-1',$1,'attachments','circle_members','circle-1')", [alice]);
    await db.query("SELECT public.set_post_field_audience_v1('post-1',$1,'metrics','only_me',NULL)", [alice]);

    // Non-follower Bob cannot view followers field; can view circle-1 attachments; cannot view only_me metrics.
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','evidence',$1) AS v", [bob])).rows[0].v).toBe(false);
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','attachments',$1) AS v", [bob])).rows[0].v).toBe(true);
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','metrics',$1) AS v", [bob])).rows[0].v).toBe(false);
    // Carol is not in circle-1.
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','attachments',$1) AS v", [carol])).rows[0].v).toBe(false);

    // Non-member cannot assign a post field to a Circle they do not belong to.
    await expect(db.query(
      "SELECT public.set_post_field_audience_v1('post-1',$1,'attachments','circle_members','circle-2')",
      [alice],
    )).rejects.toMatchObject({ code: "42501" });

    // Once Bob follows Alice, followers field becomes visible.
    await db.query("INSERT INTO public.user_follows(follower_id, following_id) VALUES ($1,$2)", [bob, alice]);
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','evidence',$1) AS v", [bob])).rows[0].v).toBe(true);

    // Bilateral block immediately revokes field visibility even for followers / Circle members.
    await db.query("INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1,$2)", [alice, bob]);
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','evidence',$1) AS v", [bob])).rows[0].v).toBe(false);
    expect((await db.query<{ v: boolean }>("SELECT public.can_view_post_field_v1('post-1','attachments',$1) AS v", [bob])).rows[0].v).toBe(false);
  });

  it("Proposal J (0042): handles single-use OTP verification, expiry, and attempt lockouts", async () => {
    const goodHash = "a".repeat(64);
    const badHash = "b".repeat(64);
    await db.query("SELECT public.start_phone_verification_v1($1,'+254700000001',$2,'msg-1',300)", [alice, goodHash]);
    expect((await db.query<{ r: string }>("SELECT public.verify_phone_otp_v1($1,$2) AS r", [alice, goodHash])).rows[0].r).toBe("verified");
    // Single-use replay blocked.
    expect((await db.query<{ r: string }>("SELECT public.verify_phone_otp_v1($1,$2) AS r", [alice, goodHash])).rows[0].r).toBe("already_used");

    // 5 wrong attempts lock account.
    await db.query("SELECT public.start_phone_verification_v1($1,'+254700000002',$2,'msg-2',300)", [bob, goodHash]);
    for (let i = 0; i < 4; i += 1) {
      expect((await db.query<{ r: string }>("SELECT public.verify_phone_otp_v1($1,$2) AS r", [bob, badHash])).rows[0].r).toBe("invalid_code");
    }
    expect((await db.query<{ r: string }>("SELECT public.verify_phone_otp_v1($1,$2) AS r", [bob, badHash])).rows[0].r).toBe("locked");
    expect((await db.query<{ r: string }>("SELECT public.verify_phone_otp_v1($1,$2) AS r", [bob, goodHash])).rows[0].r).toBe("locked");
  });

  it("Proposal K (0043): delivers Circle notifications per recipient preference and skips muted accounts", async () => {
    await db.query("SELECT public.set_circle_notification_preference_v1('circle-1',$1,'muted')", [bob]);
    const countMuted = await db.query<{ c: number }>(
      "SELECT public.enqueue_circle_notification_v1('circle-1',$1,'checkin','chk-1') AS c",
      [alice],
    );
    expect(countMuted.rows[0].c).toBe(0);

    await db.query("SELECT public.set_circle_notification_preference_v1('circle-1',$1,'all')", [bob]);
    const countAll = await db.query<{ c: number }>(
      "SELECT public.enqueue_circle_notification_v1('circle-1',$1,'checkin','chk-2') AS c",
      [alice],
    );
    expect(countAll.rows[0].c).toBe(1);
    // Duplicate source event deduplicates.
    const dup = await db.query<{ c: number }>(
      "SELECT public.enqueue_circle_notification_v1('circle-1',$1,'checkin','chk-2') AS c",
      [alice],
    );
    expect(dup.rows[0].c).toBe(0);
  });

  it("Proposal M (0044): computes fixed server XP idempotently and produces SQL leaderboard rankings", async () => {
    const first = await db.query<{ xp: number }>("SELECT public.award_xp_event_v1($1,'brain_deposit','k1') AS xp", [alice]);
    const replay = await db.query<{ xp: number }>("SELECT public.award_xp_event_v1($1,'brain_deposit','k1') AS xp", [alice]);
    expect(first.rows[0].xp).toBe(20);
    expect(replay.rows[0].xp).toBe(20);

    await db.query("SELECT public.award_xp_event_v1($1,'habit_completed','k2')", [bob]);
    const board = await db.query<{ user_id: string; total_xp: string; rank: string }>(
      "SELECT user_id, total_xp, rank FROM public.list_xp_leaderboard_v1(30, 10)",
    );
    expect(board.rows.map((r) => ({ user_id: r.user_id, total_xp: Number(r.total_xp), rank: Number(r.rank) }))).toEqual([
      { user_id: alice, total_xp: 20, rank: 1 },
      { user_id: bob, total_xp: 5, rank: 2 },
    ]);
  });

  it("Proposal N (0045): enforces Circle path matching, membership, host check, and unanimous consent", async () => {
    const room = await db.query<{ id: string }>(
      "INSERT INTO public.circle_live_rooms_v1(community_id, host_user_id, title) VALUES ('circle-1',$1,'Session') RETURNING id",
      [alice],
    );
    const roomId = room.rows[0].id;

    // Cross-Circle roomId spoofing (room belongs to circle-1, route says circle-2) fails closed.
    expect((await db.query<{ ok: boolean }>("SELECT public.join_circle_live_room_v1($1,'circle-2',$2) AS ok", [roomId, carol])).rows[0].ok).toBe(false);

    // Non-member Carol is rejected on circle-1.
    await expect(db.query("SELECT public.join_circle_live_room_v1($1,'circle-1',$2)", [roomId, carol])).rejects.toMatchObject({ code: "42501" });

    await db.query("SELECT public.join_circle_live_room_v1($1,'circle-1',$2)", [roomId, alice]);
    await db.query("SELECT public.join_circle_live_room_v1($1,'circle-1',$2)", [roomId, bob]);

    // Recording blocked while Bob has not consented.
    await db.query("SELECT public.set_live_room_recording_consent_v1($1,'circle-1',$2,true)", [roomId, alice]);
    await expect(db.query("SELECT public.start_circle_live_room_recording_v1($1,'circle-1',$2)", [roomId, alice])).rejects.toMatchObject({ code: "42501" });

    // Once Bob consents, recording starts; if Bob withdraws consent, recording pauses immediately.
    await db.query("SELECT public.set_live_room_recording_consent_v1($1,'circle-1',$2,true)", [roomId, bob]);
    expect((await db.query<{ ok: boolean }>("SELECT public.start_circle_live_room_recording_v1($1,'circle-1',$2) AS ok", [roomId, alice])).rows[0].ok).toBe(true);
    await db.query("SELECT public.set_live_room_recording_consent_v1($1,'circle-1',$2,false)", [roomId, bob]);
    const rec = await db.query<{ recording_active: boolean }>("SELECT recording_active FROM public.circle_live_rooms_v1 WHERE id=$1", [roomId]);
    expect(rec.rows[0].recording_active).toBe(false);

    // Cross-Circle consent & start attempts also fail closed.
    expect((await db.query<{ ok: boolean }>("SELECT public.set_live_room_recording_consent_v1($1,'circle-2',$2,true) AS ok", [roomId, alice])).rows[0].ok).toBe(false);
    expect((await db.query<{ ok: boolean }>("SELECT public.start_circle_live_room_recording_v1($1,'circle-2',$2) AS ok", [roomId, alice])).rows[0].ok).toBe(false);

    // NULL host_user_id must still reject any actor rather than bypassing <> NULL.
    const orphanRoom = await db.query<{ id: string }>(
      "INSERT INTO public.circle_live_rooms_v1(community_id, host_user_id, title) VALUES ('circle-1',NULL,'Orphan') RETURNING id",
    );
    await db.query("SELECT public.join_circle_live_room_v1($1,'circle-1',$2)", [orphanRoom.rows[0].id, bob]);
    await db.query("SELECT public.set_live_room_recording_consent_v1($1,'circle-1',$2,true)", [orphanRoom.rows[0].id, bob]);
    await expect(db.query("SELECT public.start_circle_live_room_recording_v1($1,'circle-1',$2)", [orphanRoom.rows[0].id, bob])).rejects.toMatchObject({ code: "42501" });

    // Ended rooms reject late consent updates.
    await db.query("UPDATE public.circle_live_rooms_v1 SET ended_at = now() WHERE id = $1", [roomId]);
    expect((await db.query<{ ok: boolean }>("SELECT public.set_live_room_recording_consent_v1($1,'circle-1',$2,true) AS ok", [roomId, alice])).rows[0].ok).toBe(false);
  });

  it("Proposal O (0046): enforces CAS revisions, owner-only merge, and deterministic conflict detection", async () => {
    const main = await db.query<{ id: string }>(
      "SELECT public.fork_brain_branch_v1('brain-1','main',$1,0,$2::jsonb) AS id",
      [alice, JSON.stringify([{ id: "root", label: "Root" }])],
    );
    const feat = await db.query<{ id: string }>(
      "SELECT public.fork_brain_branch_v1('brain-1','feature-a',$1,1,$2::jsonb) AS id",
      [alice, JSON.stringify([{ id: "root", label: "Root" }, { id: "n2", label: "Added" }])],
    );

    // Non-owner cannot commit or merge.
    await expect(db.query(
      "SELECT public.commit_brain_branch_v1($1,$2,1,'[]'::jsonb)",
      [feat.rows[0].id, bob],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(db.query(
      "SELECT public.merge_brain_branch_v1($1,$2,$3)",
      [feat.rows[0].id, main.rows[0].id, bob],
    )).rejects.toMatchObject({ code: "42501" });

    // Clean merge succeeds without duplicating root.
    const clean = await db.query<{ res: { merged: boolean; conflicts: string[]; revision: number } }>(
      "SELECT public.merge_brain_branch_v1($1,$2,$3) AS res",
      [feat.rows[0].id, main.rows[0].id, alice],
    );
    expect(clean.rows[0].res).toEqual({ merged: true, conflicts: [], revision: 2 });

    // Stale CAS commit reports conflict cleanly.
    const stale = await db.query<{ res: { committed: boolean; conflict: boolean; currentRevision: number } }>(
      "SELECT public.commit_brain_branch_v1($1,$2,1,'[]'::jsonb) AS res",
      [main.rows[0].id, alice],
    );
    expect(stale.rows[0].res).toEqual({ committed: false, conflict: true, currentRevision: 2 });

    // Divergent payload on shared node produces deterministic conflict list.
    await db.query(
      "SELECT public.commit_brain_branch_v1($1,$2,1,$3::jsonb)",
      [feat.rows[0].id, alice, JSON.stringify([{ id: "root", label: "Changed Root" }])],
    );
    const conflicted = await db.query<{ res: { merged: boolean; conflicts: string[]; revision: number } }>(
      "SELECT public.merge_brain_branch_v1($1,$2,$3) AS res",
      [feat.rows[0].id, main.rows[0].id, alice],
    );
    expect(conflicted.rows[0].res).toEqual({ merged: false, conflicts: ["root"], revision: 2 });
  });
});
