import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const owner = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const moderator = "00000000-0000-4000-8000-000000000003";
const req = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const fp = (value: unknown) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

let db: PGlite;

async function enableAllCircleParityFlags() {
  await db.exec(`
    INSERT INTO public.server_feature_flags(name, enabled) VALUES
      ('shared_communities_v1', true),
      ('shared_community_moderation_queue_v1', true),
      ('shared_community_content_v1', true),
      ('shared_community_platform_v1', true)
    ON CONFLICT (name) DO UPDATE SET enabled = true;
  `);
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
      id text PRIMARY KEY, name text NOT NULL, privacy text NOT NULL DEFAULT 'public',
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL, membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id, user_id)
    );
    CREATE TABLE public.community_member_bans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      expires_at timestamptz,
      revoked_at timestamptz
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.communities(id, name) VALUES ('circle-parity', 'Circle Parity');
    INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES
      ('circle-parity', '00000000-0000-4000-8000-000000000001', 'steward', 'active'),
      ('circle-parity', '00000000-0000-4000-8000-000000000002', 'contributor', 'active'),
      ('circle-parity', '00000000-0000-4000-8000-000000000003', 'curator', 'active');
    CREATE OR REPLACE FUNCTION public.can_manage_community_members_v1(
      p_community_id text, p_actor_id uuid, p_capability text
    ) RETURNS boolean LANGUAGE sql STABLE AS $fn$
      SELECT p_capability = 'content_moderation' AND p_actor_id IN (
        '00000000-0000-4000-8000-000000000001'::uuid,
        '00000000-0000-4000-8000-000000000003'::uuid
      );
    $fn$;
  `);
  await db.exec(await readFile("supabase/proposals/0038_circle_mutes_reports_moderation_queue_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/0039_circle_settings_rules_content_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/0040_circle_chat_search_badges_v1.sql", "utf8"));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    UPDATE public.server_feature_flags SET enabled = false;
    DELETE FROM public.community_moderation_decisions;
    DELETE FROM public.community_content_reports;
    DELETE FROM public.community_member_enforcements;
    DELETE FROM public.community_admin_assist_rules;
    DELETE FROM public.community_scheduled_posts;
    DELETE FROM public.community_guides;
    DELETE FROM public.community_files;
    DELETE FROM public.community_rules;
    DELETE FROM public.community_chat_messages;
    DELETE FROM public.community_chat_participants;
    DELETE FROM public.community_chat_channels;
    DELETE FROM public.community_badges;
  `);
});

afterAll(async () => { await db?.close(); });

describe("Circle Parity proposals 0038-0040", () => {
  it("inserts all three server flags default-off and revokes client table access", async () => {
    const flags = await db.query<{ name: string; enabled: boolean }>(
      "SELECT name, enabled FROM public.server_feature_flags ORDER BY name",
    );
    expect(flags.rows).toEqual([
      { name: "shared_community_content_v1", enabled: false },
      { name: "shared_community_moderation_queue_v1", enabled: false },
      { name: "shared_community_platform_v1", enabled: false },
    ]);
    const privs = await db.query<{ anon_enf: boolean; auth_rep: boolean; svc_enf: boolean; svc_rpc: boolean; anon_rpc: boolean }>(`
      SELECT
        has_table_privilege('anon', 'public.community_member_enforcements', 'SELECT') AS anon_enf,
        has_table_privilege('authenticated', 'public.community_content_reports', 'SELECT') AS auth_rep,
        has_table_privilege('service_role', 'public.community_member_enforcements', 'SELECT') AS svc_enf,
        has_function_privilege('service_role', 'public.issue_community_member_enforcement_v1(text,uuid,uuid,text,text,text,timestamptz,uuid,uuid,text)', 'EXECUTE') AS svc_rpc,
        has_function_privilege('anon', 'public.issue_community_member_enforcement_v1(text,uuid,uuid,text,text,text,timestamptz,uuid,uuid,text)', 'EXECUTE') AS anon_rpc
    `);
    expect(privs.rows[0]).toEqual({
      anon_enf: false,
      auth_rep: false,
      svc_enf: false,
      svc_rpc: true,
      anon_rpc: false,
    });
  });

  it("enforces mute/appeal overturn lifecycle, content reporting, and moderation queue decisions", async () => {
    await enableAllCircleParityFlags();
    const expiry = new Date(Date.now() + 24 * 3600_000).toISOString();

    const enf = await db.query<{ enforcement_id: string }>(
      "SELECT enforcement_id FROM public.issue_community_member_enforcement_v1('circle-parity',$1,$2,'mute','spam','Repeat links',$3,NULL,$4,$5)",
      [moderator, member, expiry, req(1), fp({ m: 1 })],
    );
    const mutedBefore = await db.query<{ muted: boolean }>(
      "SELECT public.is_community_member_muted_or_suspended_v1('circle-parity', $1) AS muted",
      [member],
    );
    expect(mutedBefore.rows[0].muted).toBe(true);

    // Non-moderator cannot read queue.
    await expect(db.query(
      "SELECT * FROM public.list_community_moderation_queue_v1('circle-parity',$1,'open',50)",
      [member],
    )).rejects.toMatchObject({ code: "42501" });

    // Appeal + overturn lifts mute atomically.
    const appealed = await db.query<{ ok: boolean }>(
      "SELECT public.submit_community_enforcement_appeal_v1('circle-parity',$1,$2,'Context was research',$3,$4) AS ok",
      [member, enf.rows[0].enforcement_id, req(2), fp({ a: 2 })],
    );
    expect(appealed.rows[0].ok).toBe(true);
    const overturned = await db.query<{ ok: boolean }>(
      "SELECT public.resolve_community_enforcement_appeal_v1('circle-parity',$1,$2,'overturned',$3,$4) AS ok",
      [owner, enf.rows[0].enforcement_id, req(3), fp({ r: 3 })],
    );
    expect(overturned.rows[0].ok).toBe(true);
    const mutedAfter = await db.query<{ muted: boolean }>(
      "SELECT public.is_community_member_muted_or_suspended_v1('circle-parity', $1) AS muted",
      [member],
    );
    expect(mutedAfter.rows[0].muted).toBe(false);

    // Content report + queue decision.
    const rep = await db.query<{ report_id: string }>(
      "SELECT report_id FROM public.submit_community_content_report_v1('circle-parity',$1,'post','post-1','off_topic','Not aligned',NULL,$2,$3)",
      [member, req(4), fp({ rep: 4 })],
    );
    const queue = await db.query<{ report_id: string }>(
      "SELECT report_id FROM public.list_community_moderation_queue_v1('circle-parity',$1,'open',50)",
      [moderator],
    );
    expect(queue.rows[0].report_id).toBe(rep.rows[0].report_id);

    const decided = await db.query<{ ok: boolean }>(
      "SELECT public.decide_community_report_v1('circle-parity',$1,$2,'dismissed','Reviewed OK','v1',$3,$4) AS ok",
      [moderator, rep.rows[0].report_id, req(5), fp({ d: 5 })],
    );
    expect(decided.rows[0].ok).toBe(true);
  });

  it("manages versioned rules, media lifecycle, and lease-claimed scheduled posts", async () => {
    await enableAllCircleParityFlags();
    await db.query(
      "SELECT public.upsert_community_rule_v1('circle-parity',$1,1,'Cite primary sources','Provide source links.')",
      [owner],
    );
    await db.query(
      "SELECT public.upsert_community_rule_v1('circle-parity',$1,1,'Cite primary sources v2','Updated guideline.')",
      [owner],
    );
    const rules = await db.query<{ version: number; title: string }>(
      "SELECT version, title FROM public.list_community_rules_v1('circle-parity',$1)",
      [member],
    );
    expect(rules.rows[0]).toEqual({ version: 2, title: "Cite primary sources v2" });

    // Non-circle prefix path rejected.
    await expect(db.query(
      "SELECT * FROM public.register_community_media_v1('circle-parity',$1,'file','Doc','','circle-files','other-circle/doc.pdf','application/pdf',1024,$2,false,$3,$4)",
      [member, "a".repeat(64), req(6), fp({ f: 6 })],
    )).rejects.toMatchObject({ code: "22023" });

    const media = await db.query<{ media_id: string }>(
      "SELECT media_id FROM public.register_community_media_v1('circle-parity',$1,'photo','Chart','','circle-photos','circle-parity/chart.png','image/png',2048,$2,false,$3,$4)",
      [member, "b".repeat(64), req(7), fp({ f: 7 })],
    );
    const deleted = await db.query<{ ok: boolean }>(
      "SELECT public.delete_community_media_v1('circle-parity',$1,$2) AS ok",
      [member, media.rows[0].media_id],
    );
    expect(deleted.rows[0].ok).toBe(true);

    // Scheduled post lease claim (backdate scheduled_for in test to verify claim_due).
    const sched = await db.query<{ scheduled_post_id: string }>(
      "SELECT scheduled_post_id FROM public.schedule_community_post_v1('circle-parity',$1,'Digest','Weekly notes',$2,$3,$4)",
      [owner, new Date(Date.now() + 3600_000).toISOString(), req(8), fp({ s: 8 })],
    );
    await db.query("UPDATE public.community_scheduled_posts SET scheduled_for = now() - interval '1 second' WHERE id = $1", [
      sched.rows[0].scheduled_post_id,
    ]);
    const claimed = await db.query<{ scheduled_post_id: string; attempt_count: number }>(
      "SELECT scheduled_post_id, attempt_count FROM public.claim_due_scheduled_community_posts_v1('worker-1', 60, 10)",
    );
    expect(claimed.rows).toHaveLength(1);
    expect(claimed.rows[0]).toEqual({
      scheduled_post_id: sched.rows[0].scheduled_post_id,
      attempt_count: 1,
    });
    // Second worker claim skips already leased row.
    const secondClaim = await db.query("SELECT * FROM public.claim_due_scheduled_community_posts_v1('worker-2', 60, 10)");
    expect(secondClaim.rows).toHaveLength(0);
  });

  it("enforces 50-member Circle sub-channels, blocks muted chat posters, scopes search, and verifies badge evidence", async () => {
    await enableAllCircleParityFlags();

    const channel = await db.query<{ id: string }>(
      "SELECT public.create_community_chat_channel_v1('circle-parity',$1,'study-hall','Study Hall','Weekly papers',2,$2,$3) AS id",
      [owner, req(9), fp({ c: 9 })],
    );
    const joinMember = await db.query<{ status: string }>(
      "SELECT public.join_community_chat_channel_v1('circle-parity',$1,$2) AS status",
      [channel.rows[0].id, member],
    );
    expect(joinMember.rows[0].status).toBe("joined");

    // 2-member cap reached -> third active member gets channel_full.
    const full = await db.query<{ status: string }>(
      "SELECT public.join_community_chat_channel_v1('circle-parity',$1,$2) AS status",
      [channel.rows[0].id, moderator],
    );
    expect(full.rows[0].status).toBe("channel_full");

    // Muting member blocks posting in Circle chat.
    await db.query(
      "SELECT * FROM public.issue_community_member_enforcement_v1('circle-parity',$1,$2,'mute','spam','Slow down',$3,NULL,$4,$5)",
      [owner, member, new Date(Date.now() + 3600_000).toISOString(), req(10), fp({ m: 10 })],
    );
    await expect(db.query(
      "SELECT public.post_community_chat_message_v1('circle-parity',$1,$2,$3,'Still muted')",
      [channel.rows[0].id, member, req(11)],
    )).rejects.toMatchObject({ code: "42501" });

    // Circle-scoped search finds rules inside this Circle and never leaks outside.
    await db.query("SELECT public.upsert_community_rule_v1('circle-parity',$1,1,'Biotech citations','Evidence rules')", [owner]);
    const searchHits = await db.query<{ item_kind: string; title: string }>(
      "SELECT item_kind, title FROM public.search_community_content_v1('circle-parity',$1,'Biotech',10)",
      [member],
    );
    expect(searchHits.rows[0]).toEqual({ item_kind: "rule", title: "Biotech citations" });

    // Badge qualification fails without verified evidence, succeeds once 3 verified photos exist.
    const notYet = await db.query<{ ok: boolean }>(
      "SELECT public.evaluate_and_award_community_badge_v1('circle-parity',$1,'visual_storyteller') AS ok",
      [member],
    );
    expect(notYet.rows[0].ok).toBe(false);
    for (let i = 1; i <= 3; i += 1) {
      await db.query(
        "SELECT * FROM public.register_community_media_v1('circle-parity',$1,'photo',$2,'','circle-photos',$3,'image/png',512,$4,false,$5,$6)",
        [member, `Photo ${i}`, `circle-parity/p-${i}.png`, `${i}`.repeat(64), req(20 + i), fp({ p: i })],
      );
    }
    const awarded = await db.query<{ ok: boolean }>(
      "SELECT public.evaluate_and_award_community_badge_v1('circle-parity',$1,'visual_storyteller') AS ok",
      [member],
    );
    expect(awarded.rows[0].ok).toBe(true);
  });
});
