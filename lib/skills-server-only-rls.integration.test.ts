import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const proposal = () => readFile("supabase/proposals/0020_skills_server_only_rls.sql", "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.skills (
      id text PRIMARY KEY,
      title text NOT NULL,
      status text NOT NULL CHECK (status IN ('private','in_review','published'))
    );
    GRANT ALL ON TABLE public.skills TO anon, authenticated, service_role;
    INSERT INTO public.skills(id,title,status) VALUES
      ('private-1','Private skill','private'),
      ('review-1','Review skill','in_review'),
      ('published-1','Published skill','published');
  `);
}, 30000);

afterAll(async () => { await db?.close(); });

describe("skills server-only RLS proposal", () => {
  it("blocks direct browser-role access to all skill states", async () => {
    await db.exec(await proposal());
    await db.exec(await proposal()); // Reapplication is safe.

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await expect(db.query("SELECT id,title,status FROM public.skills"))
          .rejects.toMatchObject({ code: "42501" });
        await expect(db.query("INSERT INTO public.skills(id,title,status) VALUES ('attacker','x','published')"))
          .rejects.toMatchObject({ code: "42501" });
        await expect(db.query("DELETE FROM public.skills"))
          .rejects.toMatchObject({ code: "42501" });
      } finally {
        await db.exec("RESET ROLE");
      }
    }
  });

  it("preserves trusted server access for API-side publication filtering", async () => {
    await db.exec("SET ROLE service_role");
    try {
      const rows = await db.query("SELECT id,status FROM public.skills ORDER BY id");
      expect(rows.rows).toHaveLength(3);
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("stops if the table or required status column is absent", async () => {
    const driftDb = new PGlite();
    try {
      await driftDb.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE public.skills(id text)");
      await expect(driftDb.exec(await proposal())).rejects.toThrow(/skills.status missing/);
    } finally {
      await driftDb.close();
    }
  });
});
