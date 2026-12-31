/** Self-votes, reports, database-awarded XP and handshake limits, on real PostgreSQL. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";

const connectionString = process.env.PG_TEST_URL;
if (!connectionString) throw new Error("PG_TEST_URL is required");
const pool = new Pool({ connectionString, max: 16, connectionTimeoutMillis: 5_000 });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [AUTHOR, READER, OLD_A, OLD_B, OLD_C, OLD_D, NEW_A] = [1, 2, 3, 4, 5, 6, 7].map(id);

const MIGRATIONS = [
  "supabase/migrations/20261227090000_no_self_votes_v1.sql",
  "supabase/migrations/20261227091000_personality_results_v1.sql",
  "supabase/migrations/20261227092000_post_reports_v1.sql",
  "supabase/migrations/20261227093000_xp_awarded_by_database_v1.sql",
  "supabase/migrations/20261228111229_handshake_trust_limits_v1.sql",
  "supabase/migrations/20261227095000_messaging_respects_blocks_v1.sql",
];

async function asRole<T>(role: string, sql: string, values: unknown[] = []): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await client.query(sql, values);
    await client.query("COMMIT");
    return result.rows as T[];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
const one = async (sql: string, values: unknown[] = []) => Number((await pool.query(sql, values)).rows[0].v);
const rejects = (work: Promise<unknown>, code: string) =>
  assert.rejects(work, (error: { code?: string }) => error.code === code, `expected ${code}`);

async function setup() {
  const found = await one(`SELECT count(*) AS v FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','v','S')`);
  if (found !== 0) throw new Error("Refusing to run: PG_TEST_URL must point to a new, empty database.");
  await pool.query(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO PUBLIC;
    CREATE SCHEMA auth; CREATE SCHEMA private;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users(id), username text,
      display_name text, avatar_url text, trust_score numeric NOT NULL DEFAULT 0.5,
      is_discoverable boolean NOT NULL DEFAULT true, mutual_match_opt_in boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.user_blocks(blocker_id uuid, blocked_id uuid);
    CREATE TABLE public.mutual_handshakes(user_low_id uuid, user_high_id uuid, initiated_by uuid,
      status text NOT NULL, confirmed_at timestamptz, PRIMARY KEY (user_low_id, user_high_id));
    CREATE TABLE public.posts(id text PRIMARY KEY, user_id uuid REFERENCES auth.users(id), post_type text);
    CREATE TABLE public.brains(id text PRIMARY KEY, author_id uuid);
    CREATE TABLE public.reactions(target_type text, target_id text, user_id uuid, reaction_type text);
    CREATE TABLE public.conversation_participants(conversation_id text, user_id uuid);
    CREATE TABLE public.messages(conversation_id text, sender_id uuid, content text);
    -- Stand-in for the real visibility rule: ids starting with "hidden" are not visible.
    CREATE FUNCTION private.can_view_post_v1(p_post_id text, p_viewer_id uuid) RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT EXISTS (SELECT 1 FROM public.posts WHERE id = p_post_id) AND p_post_id NOT LIKE 'hidden%' $$;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
  `);
  const users = [AUTHOR, READER, OLD_A, OLD_B, OLD_C, OLD_D, NEW_A];
  await pool.query("INSERT INTO auth.users(id) SELECT unnest($1::uuid[])", [users]);
  await pool.query(`INSERT INTO public.profiles(id, username, created_at)
    SELECT id, id::text, CASE WHEN id = $1 THEN now() ELSE now() - interval '90 days' END FROM auth.users`, [NEW_A]);
  // Twice each: a repeated application must not fail.
  for (const file of [...MIGRATIONS, ...MIGRATIONS]) await pool.query(await readFile(file, "utf8"));
}

async function selfVotes() {
  await asRole("service_role", "INSERT INTO public.posts VALUES ('mine', $1, 'post')", [AUTHOR]);
  const vote = "INSERT INTO public.reactions VALUES ('post', 'mine', $1, $2)";
  await rejects(asRole("service_role", vote, [AUTHOR, "upvote"]), "42501");
  await asRole("service_role", vote, [READER, "upvote"]);
  await rejects(asRole("service_role", "UPDATE public.reactions SET user_id = $1", [AUTHOR]), "42501");
  await asRole("service_role", "INSERT INTO public.reactions VALUES ('post', 'mine', $1, 'repost')", [AUTHOR]);
}

async function blockedMessages() {
  await pool.query(`INSERT INTO public.conversation_participants VALUES
    ('pair', $1), ('pair', $2), ('group', $1), ('group', $2), ('group', $3)`, [OLD_C, OLD_D, OLD_A]);
  const send = "INSERT INTO public.messages VALUES ($1, $2, 'hi')";
  await asRole("service_role", send, ["pair", OLD_C]);
  await pool.query("INSERT INTO public.user_blocks VALUES ($1, $2)", [OLD_D, OLD_C]);
  await rejects(asRole("service_role", send, ["pair", OLD_C]), "42501");
  await rejects(asRole("service_role", send, ["pair", OLD_D]), "42501");
  await asRole("service_role", send, ["group", OLD_C]);
  await pool.query("DELETE FROM public.user_blocks WHERE blocker_id = $1", [OLD_D]);
  await asRole("service_role", send, ["pair", OLD_C]);
}

async function reports() {
  const report = (post: string, user: string) =>
    asRole<{ r: string }>("service_role", "SELECT public.submit_post_report_v1($1, $2) AS r", [post, user]);
  assert.equal((await report("mine", READER))[0].r, "reported");
  assert.equal((await report("mine", READER))[0].r, "already_reported");
  await rejects(report("missing", READER), "P0002");
  await pool.query("INSERT INTO public.posts(id, user_id, post_type) SELECT 'r' || g, $1, 'post' FROM generate_series(1, 30) g", [AUTHOR]);
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => report(`r${i + 1}`, OLD_A)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 20, "daily cap holds under parallel reports");
  await rejects(asRole("authenticated", "SELECT * FROM public.post_reports"), "42501");
  await rejects(asRole("anon", "SELECT public.submit_post_report_v1('mine', $1)", [READER]), "42501");
}

async function xp() {
  const total = (user: string) => one("SELECT coalesce(sum(amount),0) AS v FROM public.xp_ledger_v1 WHERE owner_id=$1", [user]);
  assert.equal(await total(AUTHOR), 50, "31 posts in a day earn only five awards");
  await asRole("service_role", "INSERT INTO public.posts VALUES ('ans', $1, 'answer')", [READER]);
  await asRole("service_role", "INSERT INTO public.brains VALUES ('b1', $1)", [READER]);
  assert.equal(await total(READER), 40);
  await rejects(asRole("service_role", "INSERT INTO public.xp_ledger_v1(owner_id, action, amount, idempotency_key) VALUES ($1, 'brain_created', 25, 'forged-key')", [READER]), "42501");
  const board = await asRole<{ b: unknown }>("service_role", "SELECT public.leaderboard_v1('weekly', 5) AS b");
  assert.ok(board.length > 0);
  // A deleted account cannot earn, and that must not block the save.
  await pool.query("DELETE FROM public.xp_action_values_v1 WHERE false");
  await pool.query("ALTER TABLE public.xp_ledger_v1 ADD CONSTRAINT boom CHECK (owner_id <> '" + OLD_B + "')");
  await asRole("service_role", "INSERT INTO public.posts VALUES ('still-saved', $1, 'post')", [OLD_B]);
  assert.equal(await one("SELECT count(*) AS v FROM public.posts WHERE id='still-saved'"), 1);
}

async function handshakes() {
  const shake = async (a: string, b: string) => {
    await asRole("service_role", "SELECT public.mutual_handshake_v1($1, $2)", [a, b]);
    await asRole("service_role", "SELECT public.mutual_handshake_v1($1, $2)", [b, a]);
  };
  const trust = (user: string) => one("SELECT trust_score AS v FROM public.profiles WHERE id=$1", [user]);
  await shake(OLD_A, NEW_A);
  assert.equal(await trust(OLD_A), 0.5, "a new account raises nobody");
  assert.equal(await trust(NEW_A), 0.5);
  // OLD_A already has one confirmation this week: the second counts, the third does not.
  await shake(OLD_A, OLD_B);
  assert.equal(await trust(OLD_A), 0.55);
  await shake(OLD_A, OLD_C);
  assert.equal(await trust(OLD_A), 0.55);
  assert.equal(await trust(OLD_C), 0.55);
}

try {
  await setup();
  await selfVotes();
  await blockedMessages();
  await reports();
  await xp();
  await handshakes();
  console.log("trust-and-safety PostgreSQL checks passed");
} finally {
  await pool.end();
}
