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
      "PHONE_HASH_SECRET",
      "SMS_PROVIDER_URL",
      "SMS_PROVIDER_TOKEN",
      "EMAIL_PROVIDER_URL",
      "EMAIL_PROVIDER_TOKEN",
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

    for (const pathname of ["/server.cjs", "/SERVER.CJS", "/Server.Cjs.Map", "/server.cjs.map", "/assets/index-abc.js.map", "/%73erver.cjs"]) {
      const res = await worker.fetch(new Request(`https://mindspool.app${pathname}`), env);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    const headArtifact = await worker.fetch(new Request("https://mindspool.app/SERVER.CJS", { method: "HEAD" }), env);
    expect(headArtifact.status).toBe(404);
    expect(await headArtifact.text()).toBe("");
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it("supports HEAD on SSR routes and returns 404 no-store for missing static assets instead of SPA HTML", async () => {
    const assetsFetch = vi.fn();
    const env = {
      ASSETS: { fetch: assetsFetch },
      RATE_LIMITER: { idFromName: vi.fn(), get: vi.fn() },
      RATE_LIMIT_HASH_SECRET: "x".repeat(32),
      CANONICAL_ORIGIN: "https://mindspool.app",
      SUPABASE_URL: "https://project.supabase.co",
    };

    const headSitemap = await worker.fetch(new Request("https://mindspool.app/sitemap.xml", { method: "HEAD" }), env);
    expect(headSitemap.status).toBe(200);
    expect(headSitemap.headers.get("content-type")).toContain("application/xml");
    expect(await headSitemap.text()).toBe("");

    const headLlms = await worker.fetch(new Request("https://mindspool.app/llms.txt", { method: "HEAD" }), env);
    expect(headLlms.status).toBe(200);
    expect(headLlms.headers.get("content-type")).toContain("text/plain");
    expect(await headLlms.text()).toBe("");

    const headDq = await worker.fetch(new Request("https://mindspool.app/data-quality", { method: "HEAD" }), env);
    expect(headDq.status).toBe(200);
    expect(headDq.headers.get("content-type")).toContain("text/html");
    expect(headDq.headers.get("content-security-policy-report-only")).toContain("nonce-");
    expect(await headDq.text()).toBe("");

    for (const pathname of ["/assets/missing-12345678.js", "/assets/missing-12345678.css", "/missing-script.js"]) {
      const getMissing = await worker.fetch(new Request(`https://mindspool.app${pathname}`), env);
      expect(getMissing.status).toBe(404);
      expect(getMissing.headers.get("cache-control")).toBe("no-store");
      const headMissing = await worker.fetch(new Request(`https://mindspool.app${pathname}`, { method: "HEAD" }), env);
      expect(headMissing.status).toBe(404);
      expect(await headMissing.text()).toBe("");
    }
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it("serves SPA client routes from the root shell with non-cacheable headers and CSPRO", async () => {
    const assetsFetch = vi.fn().mockImplementation(async () =>
      new Response('<!doctype html><html><head><style>body{}</style></head><body><div id="root"></div></body></html>', {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    );
    const env = {
      ASSETS: { fetch: assetsFetch },
      RATE_LIMITER: { idFromName: vi.fn(), get: vi.fn() },
      RATE_LIMIT_HASH_SECRET: "x".repeat(32),
      SUPABASE_URL: "https://project.supabase.co",
    };

    const res = await worker.fetch(new Request("https://mindspool.app/community"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
    expect(res.headers.get("content-security-policy-report-only")).toContain("nonce-");
    const html = await res.text();
    expect(html).toContain("<style nonce=");
    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(new URL((assetsFetch.mock.calls[0][0] as Request).url).pathname).toBe("/");

    const headRes = await worker.fetch(new Request("https://mindspool.app/community", { method: "HEAD" }), env);
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");
  });
});
