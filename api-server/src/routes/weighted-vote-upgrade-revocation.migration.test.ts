import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

describe("forward weighted-vote revocation for projects that already applied migration 0024", () => {
  it("revokes stale service-role writers without deleting legacy vote rows", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role;
        CREATE TABLE public.tiered_post_votes (
          post_id text NOT NULL,
          user_id uuid NOT NULL,
          direction text NOT NULL,
          PRIMARY KEY (post_id, user_id)
        );
        INSERT INTO public.tiered_post_votes(post_id,user_id,direction)
        VALUES ('legacy-post','00000000-0000-4000-8000-000000000001','upvote');
        GRANT ALL ON TABLE public.tiered_post_votes TO service_role;

        CREATE FUNCTION public.preview_reaction_state(uuid,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.toggle_post_reaction_atomic(text,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.set_post_reaction_atomic(text,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.set_tiered_post_vote(text,text,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.set_tiered_post_vote_v2(text,text,text,text)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.experimental_set_vote_cas(text,text,text,bigint,uuid)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
        CREATE FUNCTION public.experimental_set_vote_two_step(text,text,text,bigint,uuid)
          RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';

        GRANT EXECUTE ON FUNCTION public.preview_reaction_state(uuid,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.toggle_post_reaction_atomic(text,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.set_post_reaction_atomic(text,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.set_tiered_post_vote(text,text,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.set_tiered_post_vote_v2(text,text,text,text) TO service_role;
        GRANT EXECUTE ON FUNCTION public.experimental_set_vote_cas(text,text,text,bigint,uuid) TO service_role;
        GRANT EXECUTE ON FUNCTION public.experimental_set_vote_two_step(text,text,text,bigint,uuid) TO service_role;
      `);

      const migration = await readFile(
        "supabase/migrations/0063_reassert_weighted_vote_legacy_revocations.sql",
        "utf8",
      );
      await db.exec(migration);

      const grants = await db.query<{
        table_select: boolean;
        table_insert: boolean;
        table_update: boolean;
        anon_table_select: boolean;
        auth_table_insert: boolean;
        preview_execute: boolean;
        anon_preview_execute: boolean;
        auth_preview_execute: boolean;
        toggle_execute: boolean;
        anon_toggle_execute: boolean;
        auth_toggle_execute: boolean;
        old_setter_execute: boolean;
        experimental_execute: boolean;
      }>(`
        SELECT
          has_table_privilege('service_role','public.tiered_post_votes','SELECT') AS table_select,
          has_table_privilege('service_role','public.tiered_post_votes','INSERT') AS table_insert,
          has_table_privilege('service_role','public.tiered_post_votes','UPDATE') AS table_update,
          has_table_privilege('anon','public.tiered_post_votes','SELECT') AS anon_table_select,
          has_table_privilege('authenticated','public.tiered_post_votes','INSERT') AS auth_table_insert,
          has_function_privilege('service_role','public.preview_reaction_state(uuid,text,text)','EXECUTE') AS preview_execute,
          has_function_privilege('anon','public.preview_reaction_state(uuid,text,text)','EXECUTE') AS anon_preview_execute,
          has_function_privilege('authenticated','public.preview_reaction_state(uuid,text,text)','EXECUTE') AS auth_preview_execute,
          has_function_privilege('service_role','public.toggle_weighted_reaction(uuid,text,text,text,text)','EXECUTE') AS toggle_execute,
          has_function_privilege('anon','public.toggle_weighted_reaction(uuid,text,text,text,text)','EXECUTE') AS anon_toggle_execute,
          has_function_privilege('authenticated','public.toggle_weighted_reaction(uuid,text,text,text,text)','EXECUTE') AS auth_toggle_execute,
          has_function_privilege('service_role','public.set_tiered_post_vote(text,text,text,text)','EXECUTE') AS old_setter_execute,
          has_function_privilege('service_role','public.experimental_set_vote_two_step(text,text,text,bigint,uuid)','EXECUTE') AS experimental_execute
      `);
      expect(grants.rows[0]).toEqual({
        table_select: false,
        table_insert: false,
        table_update: false,
        anon_table_select: false,
        auth_table_insert: false,
        preview_execute: false,
        anon_preview_execute: false,
        auth_preview_execute: false,
        toggle_execute: false,
        anon_toggle_execute: false,
        auth_toggle_execute: false,
        old_setter_execute: false,
        experimental_execute: false,
      });

      const preserved = await db.query(
        "SELECT post_id,user_id,direction FROM public.tiered_post_votes",
      );
      expect(preserved.rows).toEqual([{
        post_id: "legacy-post",
        user_id: "00000000-0000-4000-8000-000000000001",
        direction: "upvote",
      }]);
    } finally {
      await db.close();
    }
  }, 15000);
});
