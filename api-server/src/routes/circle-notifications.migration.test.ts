import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Replays proposal 0036 on a disposable database.
 *
 * What matters for a notification queue: one row per event even when the
 * producer retries, a claim that only one worker can win, a failure that backs
 * off instead of vanishing, and a reader list that never shows failed rows as
 * if they had arrived.
 */

const ADA = "00000000-0000-4000-8000-00000000000a";
const BEN = "00000000-0000-4000-8000-00000000000b";

let db: PGlite;

async function enqueue(
  owner: string,
  key: string,
  kind = "circle_reply",
  email = "reader@example.com",
) {
  const { rows } = await db.query<{ result: { status: string; id: string | null } }>(
    "SELECT public.enqueue_circle_notification_v1($1, $2, $3, $4, $5, $6) AS result",
    [owner, "circle-1", kind, JSON.stringify({ circleName: "Nairobi Builders" }), key, email],
  );
  return rows[0].result;
}

async function claim(limit = 25) {
  const { rows } = await db.query<{ result: Array<Record<string, unknown>> }>(
    "SELECT public.claim_circle_notifications_v1($1) AS result",
    [limit],
  );
  return rows[0].result;
}

async function complete(id: string, delivered: boolean, error: string | null = null) {
  const { rows } = await db.query<{ result: { status: string; attempts: number } }>(
    "SELECT public.complete_circle_notification_v1($1, $2, $3) AS result",
    [id, delivered, error],
  );
  return rows[0].result;
}

async function listFor(owner: string) {
  const { rows } = await db.query<{ result: Array<Record<string, unknown>> }>(
    "SELECT public.list_circle_notifications_v1($1, 50) AS result",
    [owner],
  );
  return rows[0].result;
}

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return String((error as { code?: string }).code ?? (error as Error).message);
  }
  throw new Error("expected the call to fail");
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    INSERT INTO auth.users(id) VALUES ('${ADA}'), ('${BEN}');
  `);
  await db.exec(
    await readFile("supabase/proposals/0036_circle_notification_outbox_v1.sql", "utf8"),
  );
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec("DELETE FROM public.circle_notification_outbox_v1;");
});

describe("circle notification outbox (proposal replay)", () => {
  it("queues an event once, even when the producer retries", async () => {
    expect(await enqueue(ADA, "reply-1234")).toMatchObject({ status: "queued" });
    expect(await enqueue(ADA, "reply-1234")).toEqual({ status: "duplicate", id: null });

    const count = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.circle_notification_outbox_v1",
    );
    expect(count.rows[0].count).toBe(1);
  });

  it("claims due rows and marks them in flight with an attempt counted", async () => {
    await enqueue(ADA, "reply-aaaa");
    await enqueue(BEN, "reply-bbbb");

    const claimed = await claim();
    expect(claimed).toHaveLength(2);
    expect(claimed[0]).toMatchObject({ circle_id: "circle-1", kind: "circle_reply", attempts: 1 });

    // A second worker finds nothing: the rows are in flight.
    expect(await claim()).toHaveLength(0);
  });

  it("records success and lists the row as sent", async () => {
    await enqueue(ADA, "reply-aaaa");
    const [claimed] = await claim();
    expect(await complete(String(claimed.id), true)).toMatchObject({ status: "sent" });

    const entries = await listFor(ADA);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: "sent", kind: "circle_reply" });
  });

  it("returns a failed delivery to the queue with backoff", async () => {
    await enqueue(ADA, "reply-aaaa");
    const [claimed] = await claim();
    const result = await complete(String(claimed.id), false, "mailbox full");

    expect(result).toMatchObject({ status: "queued", attempts: 1 });

    const row = await db.query<{ available_at: string; last_error: string; status: string }>(
      "SELECT available_at, last_error, status FROM public.circle_notification_outbox_v1",
    );
    expect(row.rows[0].last_error).toBe("mailbox full");
    expect(row.rows[0].status).toBe("queued");

    // Backoff means it is not immediately claimable again.
    expect(await claim()).toHaveLength(0);
  });

  it("gives up after five attempts and stops showing the row to the reader", async () => {
    await enqueue(ADA, "reply-aaaa");

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await db.exec(
        "UPDATE public.circle_notification_outbox_v1 SET available_at = now() - interval '1 second'",
      );
      const [claimed] = await claim();
      const result = await complete(String(claimed.id), false, `attempt ${attempt} failed`);
      expect(result.status).toBe(attempt === 5 ? "failed" : "queued");
    }

    expect(await claim()).toHaveLength(0);
    expect(await listFor(ADA)).toEqual([]);
  });

  it("refuses to complete a row that is not in flight", async () => {
    await enqueue(ADA, "reply-aaaa");
    const [claimed] = await claim();
    await complete(String(claimed.id), true);

    expect(await failureOf(complete(String(claimed.id), true))).toBe("P0002");
  });

  it("keeps owners apart and validates its inputs", async () => {
    await enqueue(ADA, "reply-aaaa");
    await enqueue(BEN, "reply-bbbb");
    expect(await listFor(ADA)).toHaveLength(1);
    expect(await listFor(BEN)).toHaveLength(1);

    expect(
      await failureOf(
        db.query(
          "SELECT public.enqueue_circle_notification_v1($1, 'circle-1', 'nonsense', '{}'::jsonb, 'key-aaaaaa', 'a@b.co')",
          [ADA],
        ),
      ),
    ).toBe("23514");
    expect(await failureOf(claim(0))).toBe("22023");
    expect(
      await failureOf(
        db.query(
          "SELECT public.enqueue_circle_notification_v1('00000000-0000-4000-8000-0000000000ff', 'c', 'circle_reply', '{}'::jsonb, 'key-aaaaaa', 'a@b.co')",
        ),
      ),
    ).toBe("42501");
  });

  it("is unreachable from client roles", async () => {
    const privileges = await db.query<{ grantee: string }>(
      `SELECT grantee FROM information_schema.routine_privileges
       WHERE routine_name IN (
         'enqueue_circle_notification_v1', 'claim_circle_notifications_v1',
         'complete_circle_notification_v1', 'list_circle_notifications_v1'
       )`,
    );
    const grantees = privileges.rows.map((row) => row.grantee);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(grantees).not.toContain(role);
    }
  });
});
