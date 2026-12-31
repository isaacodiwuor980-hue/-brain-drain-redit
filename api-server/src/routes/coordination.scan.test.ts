import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), pages: vi.fn() }));
vi.mock("../lib/supabase", () => ({
  supabase: { get: db.get, update: db.update, isConfigured: () => true },
  SupabaseError: class extends Error { status = 500; },
}));
vi.mock("../lib/supabase-pages", () => ({ getAllRows: db.pages }));

import { runCoordinationScan } from "./coordination";

const NOW = Date.parse("2026-12-20T12:00:00Z");

describe("coordination scan", () => {
  beforeEach(() => {
    const downvotes = Array.from({ length: 12 }, (_, i) => ({
      target_id: "victim", user_id: `new${i}`, created_at: new Date(NOW - 3_600_000 + i * 60_000).toISOString(),
    }));
    db.pages.mockImplementation(async (_table: string, options: { filters: { reaction_type: string } }) =>
      options.filters.reaction_type === "eq.downvote" ? downvotes : []);
    db.get.mockImplementation(async (table: string) => table === "profiles"
      ? downvotes.map((v) => ({ id: v.user_id, created_at: new Date(NOW - 86_400_000).toISOString() }))
      : []);
    db.update.mockReset();
  });

  it("reports a downvote pile-on without writing any flag", async () => {
    const result = await runCoordinationScan(NOW);
    expect(result.downvoteReview).toMatchObject([{ postId: "victim", burstVotes: 12 }]);
    expect(result.flaggedPosts).toBe(0);
    expect(db.update).not.toHaveBeenCalled();
  });
});
