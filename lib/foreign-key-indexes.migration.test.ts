import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migration = await readFile("supabase/migrations/0016_foreign_key_indexes.sql", "utf8");

describe("foreign key covering indexes migration", () => {
  it("creates all 17 advisor-identified foreign-key indexes", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.brain_nodes(if_false_node_id uuid, if_true_node_id uuid);
        CREATE TABLE public.check_ins(user_id uuid);
        CREATE TABLE public.comments(user_id uuid);
        CREATE TABLE public.community_members(user_id uuid);
        CREATE TABLE public.conversation_participants(user_id uuid);
        CREATE TABLE public.experts(reviewed_by uuid);
        CREATE TABLE public.mentors(topic_id text);
        CREATE TABLE public.messages(sender_id uuid);
        CREATE TABLE public.pathways(author_id uuid, forked_from_id uuid);
        CREATE TABLE public.posts(brain_id text);
        CREATE TABLE public.recall_events(topic_id text);
        CREATE TABLE public.tiered_post_votes(user_id uuid);
        CREATE TABLE public.topic_authority_grants(reviewer_id uuid, topic_id text);
        CREATE TABLE public.topic_followers(user_id uuid);
      `);
      await db.exec(migration);
      const indexes = await db.query(`
        SELECT indexname FROM pg_indexes
        WHERE schemaname='public' AND indexname LIKE 'idx_%_fk'
      `);
      expect(indexes.rows).toHaveLength(17);
    } finally {
      await db.close();
    }
  });
});
