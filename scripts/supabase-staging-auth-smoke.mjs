#!/usr/bin/env node
/**
 * Disposable, staging-only Supabase Auth and API ownership smoke test.
 *
 * Creates two auto-confirmed test users through the Supabase Auth Admin API,
 * exercises the real API with each user's access token, then revokes sessions
 * and removes only the two users and their profiles. Never run against primary.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const STAGING_PROJECT_REF = "gscuwaoyipuujkbvdefr";
export const DIRECT_POSTGREST_DENY_TABLES = Object.freeze([
  "profiles",
  "posts",
  "comments",
  "reactions",
  "communities",
  "community_members",
  "conversations",
  "conversation_participants",
  "messages",
  "user_follows",
  "stories",
  "story_views",
  "story_media_upload_registry",
  "story_media_cleanup_jobs",
  "brain_collaboration_grants",
  "brain_collaboration_events",
  "brain_collaboration_operation_receipts",
  "brain_collaboration_branches",
  "brain_collaboration_commits",
  "brain_collaboration_change_requests",
  "user_blocks",
  "post_moderation_state",
  "tsrg_feed_snapshots",
  "tsrg_feed_snapshot_items",
  "weighted_vote_operations",
  "weighted_vote_revisions",
  "tiered_post_votes",
  "comment_votes",
  "comment_vote_operations",
  "comment_vote_revisions",
  "post_moderation_decisions",
  "community_admin_assignments",
  "community_admin_audit",
  "community_admin_qualifications",
  "community_member_bans",
  "community_member_moderation_audit",
  "mutual_handshakes",
  "server_feature_flags",
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 15_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateStagingConfig(env = process.env) {
  const required = [
    "STAGING_SUPABASE_URL",
    "STAGING_SUPABASE_PUBLISHABLE_KEY",
    "STAGING_SUPABASE_SERVICE_ROLE_KEY",
    "STAGING_API_BASE_URL",
  ];
  const missing = required.filter((name) => typeof env[name] !== "string" || !env[name].trim());
  if (missing.length) {
    throw new Error(`Missing required staging settings: ${missing.join(", ")}.`);
  }
  if (env.STAGING_SUPABASE_PUBLISHABLE_KEY === env.STAGING_SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("The staging publishable key and service-role key must be different.");
  }

  let supabaseUrl;
  let apiUrl;
  try {
    supabaseUrl = new URL(env.STAGING_SUPABASE_URL);
    apiUrl = new URL(env.STAGING_API_BASE_URL);
  } catch {
    throw new Error("Staging Supabase URL or API base URL is invalid.");
  }

  const expectedHost = `${STAGING_PROJECT_REF}.supabase.co`;
  if (
    supabaseUrl.protocol !== "https:" ||
    supabaseUrl.hostname !== expectedHost ||
    supabaseUrl.pathname !== "/" ||
    supabaseUrl.search ||
    supabaseUrl.hash ||
    supabaseUrl.username ||
    supabaseUrl.password
  ) {
    throw new Error(
      `Refusing to run: Supabase URL must target the isolated staging project ${STAGING_PROJECT_REF}.`,
    );
  }
  if (
    apiUrl.protocol !== "https:" ||
    apiUrl.pathname !== "/" ||
    apiUrl.search ||
    apiUrl.hash ||
    apiUrl.username ||
    apiUrl.password ||
    apiUrl.hostname === expectedHost
  ) {
    throw new Error(
      "Staging API base URL must be a separate HTTPS origin with no path, query or credentials.",
    );
  }

  return {
    supabaseUrl: supabaseUrl.origin,
    apiBaseUrl: apiUrl.origin,
    publishableKey: env.STAGING_SUPABASE_PUBLISHABLE_KEY,
    serviceRoleKey: env.STAGING_SUPABASE_SERVICE_ROLE_KEY,
  };
}

async function requestJson(fetchImpl, url, init, label, allowedStatuses = [200]) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`${label} request failed because the endpoint was unreachable or timed out.`);
  }

  let body = null;
  try {
    if (response.status !== 204) {
      try {
        body = await response.json();
      } catch {
        body = null;
      }
    }
  } finally {
    if (!response.bodyUsed) {
      await response.body?.cancel?.().catch(() => undefined);
    }
  }
  if (!allowedStatuses.includes(response.status)) {
    throw new Error(`${label} returned HTTP ${response.status}.`);
  }
  return { status: response.status, body, headers: response.headers };
}

function serviceHeaders(serviceRoleKey) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

async function createDisposableUser(fetchImpl, config, label) {
  const email = `brain-drain-auth-smoke+${randomUUID()}@example.com`;
  const password = randomBytes(36).toString("base64url");
  const created = await requestJson(
    fetchImpl,
    `${config.supabaseUrl}/auth/v1/admin/users`,
    {
      method: "POST",
      headers: serviceHeaders(config.serviceRoleKey),
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: `Staging Auth Smoke ${label}` },
      }),
    },
    `Create disposable account ${label}`,
    [200, 201],
  );
  const user = created.body?.user ?? created.body;
  assert(
    user && typeof user.id === "string" && UUID_PATTERN.test(user.id),
    `Supabase did not return a valid user ID for account ${label}.`,
  );
  return { id: user.id, email, password, accessToken: null, label };
}

async function signInDisposableUser(fetchImpl, config, account) {
  const result = await requestJson(
    fetchImpl,
    `${config.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: account.email, password: account.password }),
    },
    `Sign in disposable account ${account.label}`,
  );
  const sessionUser = result.body?.user;
  assert(
    typeof result.body?.access_token === "string" && sessionUser?.id === account.id,
    `Supabase returned an invalid session for account ${account.label}.`,
  );
  account.accessToken = result.body.access_token;
}

async function apiRequest(
  fetchImpl,
  config,
  path,
  { token, method = "GET", body } = {},
  label,
  statuses = [200],
) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return requestJson(
    fetchImpl,
    `${config.apiBaseUrl}${path}`,
    {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
    label,
    statuses,
  );
}

async function assertDirectPostgrestBlocked(fetchImpl, config, caller, tableName) {
  const url = new URL(`/rest/v1/${tableName}`, config.supabaseUrl);
  url.searchParams.set("select", "*");
  url.searchParams.set("limit", "1");
  const result = await requestJson(
    fetchImpl,
    url,
    {
      method: "GET",
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${caller.accessToken}`,
        Accept: "application/json",
      },
    },
    `Reject direct PostgREST access to ${tableName} for account ${caller.label}`,
    [401, 403],
  );
  assert(
    result.body?.code === "42501",
    `Direct PostgREST access to ${tableName} for account ${caller.label} did not fail with PostgreSQL insufficient_privilege (42501).`,
  );
}

async function assertDirectStoryStorageBlocked(fetchImpl, config, caller) {
  const url = new URL("/storage/v1/object/list/stories-media", config.supabaseUrl);
  const result = await requestJson(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${caller.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prefix: "",
        limit: 1,
        offset: 0,
        sortBy: { column: "name", order: "asc" },
      }),
    },
    `Reject direct Stories media listing for account ${caller.label}`,
    [400, 401, 403],
  );
  const detail = [result.body?.code, result.body?.error, result.body?.message]
    .filter(Boolean)
    .join(" ");
  assert(
    result.status !== 200 &&
      (result.body?.code === "42501" ||
        /row-level security|unauthorized|not authorized/i.test(detail)),
    `Direct Stories media listing for account ${caller.label} was not denied by Storage authorization.`,
  );
}

async function cleanupDisposableUser(fetchImpl, config, account) {
  const failures = [];
  const profileUrl = new URL("/rest/v1/profiles", config.supabaseUrl);
  profileUrl.searchParams.set("id", `eq.${account.id}`);

  try {
    await requestJson(
      fetchImpl,
      profileUrl,
      { method: "DELETE", headers: serviceHeaders(config.serviceRoleKey) },
      `Remove profile for account ${account.label}`,
      [200, 204],
    );
  } catch {
    failures.push(`profile cleanup failed for account ${account.label}`);
  }

  if (account.accessToken) {
    try {
      await requestJson(
        fetchImpl,
        `${config.supabaseUrl}/auth/v1/logout?scope=global`,
        {
          method: "POST",
          headers: {
            apikey: config.publishableKey,
            Authorization: `Bearer ${account.accessToken}`,
          },
        },
        `Revoke sessions for account ${account.label}`,
        [200, 204],
      );
    } catch {
      failures.push(`session revocation failed for account ${account.label}`);
    }
  }

  try {
    await requestJson(
      fetchImpl,
      `${config.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(account.id)}`,
      { method: "DELETE", headers: serviceHeaders(config.serviceRoleKey) },
      `Delete disposable account ${account.label}`,
      [200, 204],
    );
  } catch {
    failures.push(`Auth user cleanup failed for account ${account.label}`);
  }

  // Verify that neither the Auth identity nor the API-created profile remains.
  try {
    await requestJson(
      fetchImpl,
      `${config.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(account.id)}`,
      { method: "GET", headers: serviceHeaders(config.serviceRoleKey) },
      `Verify Auth user removal for account ${account.label}`,
      [404],
    );
  } catch {
    failures.push(
      `Auth user still exists or could not be verified as removed for account ${account.label}`,
    );
  }

  try {
    const verifyProfileUrl = new URL("/rest/v1/profiles", config.supabaseUrl);
    verifyProfileUrl.searchParams.set("select", "id");
    verifyProfileUrl.searchParams.set("id", `eq.${account.id}`);
    const remainingProfiles = await requestJson(
      fetchImpl,
      verifyProfileUrl,
      { method: "GET", headers: serviceHeaders(config.serviceRoleKey) },
      `Verify profile removal for account ${account.label}`,
      [200],
    );
    if (!Array.isArray(remainingProfiles.body) || remainingProfiles.body.length !== 0) {
      failures.push(
        `Profile row remains or could not be verified as removed for account ${account.label}`,
      );
    }
  } catch {
    failures.push(`Profile removal could not be verified for account ${account.label}`);
  }
  return failures;
}

export async function runStagingAuthSmoke({
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = (message) => console.log(message),
} = {}) {
  const config = validateStagingConfig(env);
  assert(typeof fetchImpl === "function", "A fetch implementation is required.");
  const accounts = [];
  let testFailure = null;
  let cleanupFailures = [];

  try {
    const accountA = await createDisposableUser(fetchImpl, config, "A");
    accounts.push(accountA);
    const accountB = await createDisposableUser(fetchImpl, config, "B");
    accounts.push(accountB);
    assert(
      accountA.id !== accountB.id,
      "Supabase returned the same ID for both disposable accounts.",
    );

    await Promise.all(accounts.map((account) => signInDisposableUser(fetchImpl, config, account)));

    const [meA, meB] = await Promise.all([
      apiRequest(
        fetchImpl,
        config,
        "/api/me",
        { token: accountA.accessToken },
        "Resolve account A",
      ),
      apiRequest(
        fetchImpl,
        config,
        "/api/me",
        { token: accountB.accessToken },
        "Resolve account B",
      ),
    ]);
    assert(
      meA.body?.uid === accountA.id && meA.body?.mapped === true,
      "Account A did not resolve to its own Supabase UUID.",
    );
    assert(
      meB.body?.uid === accountB.id && meB.body?.mapped === true,
      "Account B did not resolve to its own Supabase UUID.",
    );
    assert(
      meA.headers.get("cache-control")?.includes("no-store"),
      "The account identity response is missing Cache-Control: no-store.",
    );

    const [profileA, profileB] = await Promise.all([
      apiRequest(
        fetchImpl,
        config,
        "/api/me/profile",
        { token: accountA.accessToken },
        "Read account A profile",
      ),
      apiRequest(
        fetchImpl,
        config,
        "/api/me/profile",
        { token: accountB.accessToken },
        "Read account B profile",
      ),
    ]);
    assert(
      profileA.body?.profile?.id === accountA.id,
      "Account A received a profile owned by another account.",
    );
    assert(
      profileB.body?.profile?.id === accountB.id,
      "Account B received a profile owned by another account.",
    );
    assert(
      profileA.headers.get("cache-control")?.includes("no-store") &&
        profileB.headers.get("cache-control")?.includes("no-store"),
      "Profile responses must include Cache-Control: no-store.",
    );
    const profileAWithForeignQuery = await apiRequest(
      fetchImpl,
      config,
      `/api/me/profile?id=${encodeURIComponent(accountB.id)}`,
      { token: accountA.accessToken },
      "Reject account A profile query override",
    );
    assert(
      profileAWithForeignQuery.body?.profile?.id === accountA.id,
      "Account A was able to select account B's profile through a query parameter.",
    );
    const originalBDisplayName = profileB.body.profile.displayName;

    // Authenticated browser tokens must not bypass the same-origin API and
    // read another user's rows through PostgREST. Verify both directions.
    const accessChecks = accounts.flatMap((caller) =>
      DIRECT_POSTGREST_DENY_TABLES.map(
        (tableName) => () => assertDirectPostgrestBlocked(fetchImpl, config, caller, tableName),
      ),
    );
    for (let index = 0; index < accessChecks.length; index += 6) {
      await Promise.all(accessChecks.slice(index, index + 6).map((check) => check()));
    }
    await Promise.all(
      accounts.map((caller) => assertDirectStoryStorageBlocked(fetchImpl, config, caller)),
    );

    const changedName = `Staging Smoke A ${randomUUID().slice(0, 8)}`;
    const updatedA = await apiRequest(
      fetchImpl,
      config,
      "/api/me/profile",
      { token: accountA.accessToken, method: "PATCH", body: { displayName: changedName } },
      "Update account A profile",
    );
    assert(
      updatedA.body?.profile?.id === accountA.id &&
        updatedA.body?.profile?.displayName === changedName,
      "Account A profile update was not saved to account A.",
    );

    await apiRequest(
      fetchImpl,
      config,
      "/api/me/profile",
      {
        token: accountA.accessToken,
        method: "PATCH",
        body: { id: accountB.id, displayName: "Cross-account overwrite" },
      },
      "Reject account A identity override",
      [400],
    );
    const unchangedB = await apiRequest(
      fetchImpl,
      config,
      "/api/me/profile",
      { token: accountB.accessToken },
      "Re-read account B profile",
    );
    assert(
      unchangedB.body?.profile?.id === accountB.id &&
        unchangedB.body?.profile?.displayName === originalBDisplayName,
      "Account A was able to alter account B's profile.",
    );

    await apiRequest(fetchImpl, config, "/api/me", {}, "Reject missing API token", [401]);
    await apiRequest(
      fetchImpl,
      config,
      "/api/me",
      { token: config.serviceRoleKey },
      "Reject service-role key as a user session",
      [401],
    );
    await apiRequest(
      fetchImpl,
      config,
      "/api/me",
      { token: config.publishableKey },
      "Reject publishable key as a user session",
      [401],
    );

    log(
      `PASS: both signed browser sessions are denied direct PostgREST access to ${DIRECT_POSTGREST_DENY_TABLES.length} sensitive public tables (SQLSTATE 42501).`,
    );
    log(
      "PASS: both signed browser sessions are denied direct listing of the private Stories media bucket.",
    );
    log("PASS: two independent Supabase sessions resolve to their own API UUIDs.");
    log("PASS: profile writes remain caller-owned; cross-account identity override is rejected.");
    log(
      "PASS: missing, publishable and service-role credentials are not accepted as user sessions.",
    );
  } catch (error) {
    testFailure = error instanceof Error ? error : new Error("Staging Auth smoke test failed.");
  } finally {
    for (const account of [...accounts].reverse()) {
      cleanupFailures.push(...(await cleanupDisposableUser(fetchImpl, config, account)));
    }
  }

  if (cleanupFailures.length) {
    const detail = cleanupFailures.join("; ");
    throw new Error(
      testFailure
        ? `${testFailure.message} Cleanup also failed: ${detail}.`
        : `Staging Auth smoke test completed but cleanup failed: ${detail}.`,
    );
  }
  if (testFailure) throw testFailure;
  log(
    "PASS: both disposable Auth users and their profiles were removed; global refresh-token sessions were revoked (short-lived access JWTs expire naturally).",
  );
  return { createdUsers: 2, cleanedUsers: 2 };
}

const isDirectRun =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  runStagingAuthSmoke()
    .then(() => {
      console.log("Staging Auth acceptance smoke completed.");
    })
    .catch((error) => {
      console.error(
        error instanceof Error ? error.message : "Staging Auth acceptance smoke failed.",
      );
      process.exitCode = 1;
    });
}
