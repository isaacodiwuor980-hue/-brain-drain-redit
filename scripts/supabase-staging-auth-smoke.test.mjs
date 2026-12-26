import { describe, expect, it, vi } from "vitest";
import {
  runStagingAuthSmoke,
  STAGING_PROJECT_REF,
  DIRECT_POSTGREST_DENY_TABLES,
  validateStagingConfig,
} from "./supabase-staging-auth-smoke.mjs";

const validEnv = {
  STAGING_SUPABASE_URL: `https://${STAGING_PROJECT_REF}.supabase.co`,
  STAGING_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging-test",
  STAGING_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_staging-test",
  STAGING_API_BASE_URL: "https://api.staging.example.test",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("staging Supabase Auth smoke", () => {
  it("requires the exact isolated staging project and a separate HTTPS API origin", () => {
    expect(validateStagingConfig(validEnv).supabaseUrl).toBe(validEnv.STAGING_SUPABASE_URL);
    expect(() =>
      validateStagingConfig({
        ...validEnv,
        STAGING_SUPABASE_URL: "https://reemwkxwtchqsjjmtjuh.supabase.co",
      }),
    ).toThrow("Refusing to run");
    expect(() =>
      validateStagingConfig({
        ...validEnv,
        STAGING_API_BASE_URL: "http://api.example.test",
      }),
    ).toThrow("HTTPS");
    expect(() =>
      validateStagingConfig({
        ...validEnv,
        STAGING_SUPABASE_SERVICE_ROLE_KEY: validEnv.STAGING_SUPABASE_PUBLISHABLE_KEY,
      }),
    ).toThrow("must be different");
  });

  it("creates two disposable accounts, tests real API ownership and removes test data", async () => {
    const requests = [];
    const users = new Map();
    const tokens = new Map();
    const profiles = new Map();
    const createdCredentials = [];
    const logs = [];
    let nextId = 1;
    const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];

    const fetchImpl = vi.fn(async (input, init = {}) => {
      const url = new URL(input);
      requests.push({ url, init });
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(init.body) : null;

      if (url.pathname === "/auth/v1/admin/users" && method === "POST") {
        expect(body.email_confirm).toBe(true);
        const id = ids[nextId - 1];
        nextId += 1;
        users.set(id, {
          id,
          email: body.email,
          password: body.password,
          displayName: body.user_metadata.display_name,
        });
        createdCredentials.push({ email: body.email, password: body.password });
        return jsonResponse({ id, email: body.email });
      }

      if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "password") {
        const user = [...users.values()].find(
          (entry) => entry.email === body.email && entry.password === body.password,
        );
        if (!user) return jsonResponse({ error: "invalid grant" }, 400);
        const accessToken = `access-${user.id}`;
        tokens.set(accessToken, user.id);
        return jsonResponse({ access_token: accessToken, user: { id: user.id } });
      }

      if (url.pathname === "/api/me") {
        const token = (init.headers?.Authorization ?? "").replace(/^Bearer\s+/, "");
        const uid = tokens.get(token);
        return uid
          ? new Response(JSON.stringify({ uid, mapped: true }), {
              status: 200,
              headers: { "content-type": "application/json", "cache-control": "no-store" },
            })
          : jsonResponse({ error: "Authentication required" }, 401);
      }

      if (url.pathname === "/api/me/profile") {
        const token = (init.headers?.Authorization ?? "").replace(/^Bearer\s+/, "");
        const uid = tokens.get(token);
        if (!uid) return jsonResponse({ error: "Authentication required" }, 401);
        if (method === "GET") {
          if (!profiles.has(uid)) {
            profiles.set(uid, { id: uid, displayName: users.get(uid).displayName });
          }
          return new Response(JSON.stringify({ profile: profiles.get(uid) }), {
            status: 200,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          });
        }
        if (method === "PATCH") {
          if (Object.hasOwn(body, "id"))
            return jsonResponse({ error: "Invalid profile update" }, 400);
          const profile = profiles.get(uid) ?? { id: uid };
          profiles.set(uid, { ...profile, ...body });
          return jsonResponse({ profile: profiles.get(uid) });
        }
      }

      if (url.pathname === "/rest/v1/profiles" && method === "DELETE") {
        const id = url.searchParams.get("id")?.replace(/^eq\./, "");
        profiles.delete(id);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/storage/v1/object/list/stories-media" && method === "POST") {
        const token = (init.headers?.Authorization ?? "").replace(/^Bearer\s+/, "");
        return tokens.has(token)
          ? jsonResponse(
              { code: "42501", message: "new row violates row-level security policy" },
              403,
            )
          : jsonResponse({ error: "Unauthorized" }, 401);
      }

      if (url.pathname.startsWith("/rest/v1/") && method === "GET") {
        const token = (init.headers?.Authorization ?? "").replace(/^Bearer\s+/, "");
        if (tokens.has(token)) {
          return jsonResponse(
            { code: "42501", message: "permission denied for schema public" },
            403,
          );
        }
        const tableName = url.pathname.split("/").pop();
        const id = url.searchParams.get("id")?.replace(/^eq\./, "");
        return tableName === "profiles"
          ? jsonResponse(id && profiles.has(id) ? [{ id }] : [])
          : jsonResponse([]);
      }

      const deleteUser = url.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
      if (deleteUser && method === "DELETE") {
        const id = decodeURIComponent(deleteUser[1]);
        users.delete(id);
        for (const [token, uid] of tokens) if (uid === id) tokens.delete(token);
        return jsonResponse({ id });
      }
      if (deleteUser && method === "GET") {
        const id = decodeURIComponent(deleteUser[1]);
        return users.has(id)
          ? jsonResponse({ id })
          : jsonResponse({ error: "user not found" }, 404);
      }

      if (url.pathname === "/auth/v1/logout" && method === "POST") {
        const token = (init.headers?.Authorization ?? "").replace(/^Bearer\s+/, "");
        tokens.delete(token);
        return new Response(null, { status: 204 });
      }

      return jsonResponse({ error: "unexpected test request" }, 404);
    });

    const result = await runStagingAuthSmoke({
      env: validEnv,
      fetchImpl,
      log: (message) => logs.push(message),
    });

    expect(result).toEqual({ createdUsers: 2, cleanedUsers: 2 });
    expect(users.size).toBe(0);
    expect(tokens.size).toBe(0);
    expect(profiles.size).toBe(0);
    expect(createdCredentials).toHaveLength(2);
    const allLogs = logs.join("\n");
    for (const credentials of createdCredentials) {
      expect(allLogs).not.toContain(credentials.email);
      expect(allLogs).not.toContain(credentials.password);
    }
    expect(allLogs).not.toContain("access-");
    expect(allLogs).toContain(
      `signed browser sessions are denied direct PostgREST access to ${DIRECT_POSTGREST_DENY_TABLES.length} sensitive public tables`,
    );
    expect(allLogs).toContain("denied direct listing of the private Stories media bucket");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("community_members");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("brain_collaboration_grants");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("tsrg_feed_snapshots");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("comment_votes");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("community_member_bans");
    expect(DIRECT_POSTGREST_DENY_TABLES).toContain("mutual_handshakes");
    expect(allLogs).toContain("cross-account identity override is rejected");
    expect(allLogs).toContain("global refresh-token sessions were revoked");
    const foreignProfileRead = requests.find(
      ({ url, init }) =>
        url.pathname === "/api/me/profile" &&
        url.searchParams.get("id") === ids[1] &&
        init.headers?.Authorization === `Bearer access-${ids[0]}`,
    );
    expect(foreignProfileRead).toBeDefined();
  });
});
