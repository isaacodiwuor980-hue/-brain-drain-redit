import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:node", () => ({
  handleAsNodeRequest: vi.fn(),
}));

import worker, { WORKER_ENV_KEYS } from "./index";

describe("Cloudflare Worker entrypoint hardening & config parity", () => {
  it("forwards all critical secrets and Circle parity release flags", () => {
    for (const requiredKey of [
      "CANONICAL_ORIGIN",
      "CIRCLE_INVITATION_TOKEN_SECRET",
      "TSRG_CURSOR_SECRET",
      "STORY_CLEANUP_SECRET",
      "SUPABASE_SHARED_CIRCLE_INVITATIONS_ENABLED",
      "SUPABASE_SHARED_CIRCLE_EVENTS_ENABLED",
      "SUPABASE_SHARED_CIRCLE_MODERATION_QUEUE_ENABLED",
      "SUPABASE_SHARED_CIRCLE_CONTENT_ENABLED",
      "SUPABASE_SHARED_CIRCLE_PLATFORM_ENABLED",
      "SUPABASE_SAVED_POSTS_ENABLED",
      "SUPABASE_USER_BLOCKS_ENABLED",
      "SUPABASE_ACCOUNT_LIFECYCLE_ENABLED",
      "SUPABASE_CIRCLE_NOTIFICATIONS_ENABLED",
      "SUPABASE_LIVE_ROOMS_ENABLED",
      "SUPABASE_PHONE_VERIFICATION_ENABLED",
    ]) {
      expect(WORKER_ENV_KEYS).toContain(requiredKey);
    }
  });

  it("uses CANONICAL_ORIGIN rather than attacker Host headers on SSR routes", async () => {
    const env = {
      ASSETS: { fetch: vi.fn() },
      RATE_LIMITER: { idFromName: vi.fn(), get: vi.fn() },
      RATE_LIMIT_HASH_SECRET: "x".repeat(32),
      CANONICAL_ORIGIN: "https://mindspool.app",
      SUPABASE_URL: "https://project.supabase.co",
    };

    const sitemapRes = await worker.fetch(new Request("https://evil.example/sitemap.xml"), env);
    const sitemapXml = await sitemapRes.text();
    expect(sitemapRes.status).toBe(200);
    expect(sitemapXml).toContain("<loc>https://mindspool.app/</loc>");
    expect(sitemapXml).not.toContain("evil.example");

    const llmsRes = await worker.fetch(new Request("https://evil.example/llms.txt"), env);
    const llmsTxt = await llmsRes.text();
    expect(llmsRes.status).toBe(200);
    expect(llmsTxt).toContain("https://mindspool.app/data-quality");
    expect(llmsTxt).not.toContain("evil.example");

    const dqRes = await worker.fetch(new Request("https://evil.example/data-quality"), env);
    const dqHtml = await dqRes.text();
    expect(dqRes.status).toBe(200);
    expect(dqHtml).toContain("https://mindspool.app/data-quality");
    expect(dqHtml).not.toContain("evil.example");
  });

  it("blocks private build artifacts and sourcemaps with 404 no-store before touching static assets", async () => {
    const assetsFetch = vi.fn();
    const env = {
      ASSETS: { fetch: assetsFetch },
      RATE_LIMITER: { idFromName: vi.fn(), get: vi.fn() },
      RATE_LIMIT_HASH_SECRET: "x".repeat(32),
      SUPABASE_URL: "https://project.supabase.co",
    };

    for (const pathname of ["/server.cjs", "/server.cjs.map", "/assets/index-abc.js.map", "/%73erver.cjs"]) {
      const res = await worker.fetch(new Request(`https://mindspool.app${pathname}`), env);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(assetsFetch).not.toHaveBeenCalled();
  });
});
