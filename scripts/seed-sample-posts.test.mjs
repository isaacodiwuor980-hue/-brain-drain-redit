import { describe, expect, it, vi } from "vitest";
import {
  buildSamplePosts,
  seedSamplePosts,
  STAGING_PROJECT_REF,
  validateSampleSeedConfig,
} from "./seed-sample-posts.ts";

const baseEnv = {
  ALLOW_SAMPLE_POST_SEED: "true",
  NODE_ENV: "development",
  SUPABASE_URL: `https://${STAGING_PROJECT_REF}.supabase.co`,
  SUPABASE_SERVICE_ROLE_KEY: "staging-service-role-placeholder",
};
const userId = "00000000-0000-4000-8000-000000000001";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("staging sample-post seeder", () => {
  it("requires explicit opt-in and refuses primary or production targets", () => {
    expect(() => validateSampleSeedConfig({ ...baseEnv, ALLOW_SAMPLE_POST_SEED: "false" }, userId))
      .toThrow("ALLOW_SAMPLE_POST_SEED=true");
    expect(() => validateSampleSeedConfig({ ...baseEnv, NODE_ENV: "production" }, userId))
      .toThrow("disabled in NODE_ENV=production");
    expect(() => validateSampleSeedConfig({
      ...baseEnv,
      SUPABASE_URL: "https://reemwkxwtchqsjjmtjuh.supabase.co",
    }, userId)).toThrow("Refusing to seed");
    expect(() => validateSampleSeedConfig(baseEnv, "not-a-uuid")).toThrow("valid Supabase Auth UUID");
  });

  it("builds per-user unique IDs and uses only the valid General classification", () => {
    const rows = buildSamplePosts(userId, new Date("2026-12-08T00:00:00.000Z"));
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    expect(rows.every((row) => row.user_id === userId && row.topic_id === "general")).toBe(true);
    expect(rows.map((row) => row.id)).toEqual([
      "seed-00000000000040008000000000000001-post-1",
      "seed-00000000000040008000000000000001-post-2",
      "seed-00000000000040008000000000000001-post-3",
    ]);
  });

  it("verifies the staging Auth owner and inserts a non-upserting batch", async () => {
    const requests = [];
    const fetchImpl = vi.fn(async (input, init = {}) => {
      const url = new URL(input);
      requests.push({ url, init });
      if (url.pathname === `/auth/v1/admin/users/${userId}` && init.method === "GET") {
        return jsonResponse({ id: userId });
      }
      if (url.pathname === "/rest/v1/posts" && init.method === "POST") {
        const rows = JSON.parse(init.body);
        return jsonResponse(rows, 201);
      }
      return jsonResponse({ error: "unexpected request" }, 404);
    });
    const logs = [];
    const result = await seedSamplePosts({
      env: baseEnv,
      args: ["--user-id", userId],
      fetchImpl,
      log: (message) => logs.push(message),
    });
    expect(result).toEqual({ inserted: 3 });
    expect(requests).toHaveLength(2);
    expect(requests[1].init.headers.Prefer).toBe("return=representation");
    expect(requests[1].init.headers.Prefer).not.toContain("resolution=merge-duplicates");
    expect(JSON.parse(requests[1].init.body).every((row) => row.topic_id === "general")).toBe(true);
    expect(logs.join("\n")).not.toContain(baseEnv.SUPABASE_SERVICE_ROLE_KEY);
  });
});
