import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migration = () => readFile(
  "supabase/migrations/20261213190000_index_missing_fk_columns.sql",
  "utf8",
);

describe("missing foreign-key index remediation", () => {
  it("adds missing leading-column indexes and preserves existing ones", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.experts(id integer PRIMARY KEY, reviewed_by uuid);
        CREATE TABLE public.mentors(id integer PRIMARY KEY, topic_id text);
        CREATE TABLE public.recall_events(id integer PRIMARY KEY, topic_id text);
        CREATE TABLE public.communities(id integer PRIMARY KEY, created_by uuid);
        CREATE TABLE public.habits(id integer PRIMARY KEY, reviewer_id uuid);
        CREATE TABLE public.mentorship_operations(id integer PRIMARY KEY, mentorship_id uuid);
        CREATE INDEX existing_communities_created_by ON public.communities(created_by);
      `);
      await db.exec(await migration());

      const indexes = await db.query<{ tablename: string; indexname: string }>(`
        SELECT tablename, indexname
        FROM pg_catalog.pg_indexes
        WHERE schemaname='public'
        ORDER BY tablename,indexname
      `);
      const byTable = new Map<string, string[]>();
      for (const row of indexes.rows) {
        byTable.set(row.tablename, [...(byTable.get(row.tablename) ?? []), row.indexname]);
      }
      expect(byTable.get("experts")).toContain("idx_experts_reviewed_by_fk");
      expect(byTable.get("mentors")).toContain("idx_mentors_topic_id_fk");
      expect(byTable.get("recall_events")).toContain("idx_recall_events_topic_id_fk");
      expect(byTable.get("habits")).toContain("idx_habits_reviewer_id_fk");
      expect(byTable.get("mentorship_operations")).toContain("idx_mentorship_operations_mentorship_id_fk");
      expect(byTable.get("communities")).toEqual(["communities_pkey", "existing_communities_created_by"]);
    } finally {
      await db.close();
    }
  });

  it("is safe when none of the target tables exist", async () => {
    const db = new PGlite();
    try {
      await expect(db.exec(await migration())).resolves.toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
