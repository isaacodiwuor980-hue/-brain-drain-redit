#!/usr/bin/env node
/**
 * Seed three sample posts for an explicitly authorised, isolated staging user.
 *
 * This helper is deliberately locked to BRAIN-DRAIN-STAGING. It inserts one
 * atomic batch with the valid hidden "general" compatibility classification.
 * It never upserts or overwrites an existing post.
 */
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const STAGING_PROJECT_REF = "gscuwaoyipuujkbvdefr";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAMPLE_CONTENT = [
  {
    content: "Welcome to MindSpool. The default-mode network is a set of brain regions active during rest, mind-wandering and self-referential thought.",
    post_type: "post",
  },
  {
    content: "What does it mean to know something? The classical definition is justified true belief, but Gettier cases show that this is necessary and not sufficient. What is your preferred modern account of knowledge?",
    post_type: "question",
  },
  {
    content: "The law of leaky abstractions: every abstraction leaks some underlying detail. Plan for the leaks instead of assuming the abstraction is complete.",
    post_type: "post",
  },
];

export function validateSampleSeedConfig(env = process.env, userId?: string) {
  if (env.ALLOW_SAMPLE_POST_SEED !== "true") {
    throw new Error("Set ALLOW_SAMPLE_POST_SEED=true to explicitly permit staging sample-post seeding.");
  }
  if (env.NODE_ENV === "production") {
    throw new Error("Sample-post seeding is disabled in NODE_ENV=production.");
  }
  if (!UUID_PATTERN.test(userId ?? "") || !userId) {
    throw new Error("--user-id must be a valid Supabase Auth UUID.");
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  }

  let url;
  try {
    url = new URL(env.SUPABASE_URL);
  } catch {
    throw new Error("SUPABASE_URL is invalid.");
  }
  const expectedHost = `${STAGING_PROJECT_REF}.supabase.co`;
  if (
    url.protocol !== "https:" ||
    url.hostname !== expectedHost ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(`Refusing to seed: SUPABASE_URL must target staging project ${STAGING_PROJECT_REF}.`);
  }
  return {
    supabaseUrl: url.origin,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    userId,
  };
}

export function buildSamplePosts(userId: string, now = new Date()) {
  if (!UUID_PATTERN.test(userId ?? "")) throw new Error("A valid Supabase Auth UUID is required.");
  const safeUserId = userId.replace(/-/g, "").toLowerCase();
  return SAMPLE_CONTENT.map((sample, index) => ({
    id: `seed-${safeUserId}-post-${index + 1}`,
    user_id: userId,
    topic_id: "general",
    content: sample.content,
    post_type: sample.post_type,
    created_at: now.toISOString(),
  }));
}

async function requestJson(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  label: string,
  allowedStatuses = [200],
) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw new Error(`${label} request failed because the endpoint was unreachable.`);
  }
  let body: Record<string, unknown> | unknown[] | null = null;
  if (response.status !== 204) {
    try { body = await response.json(); } catch { body = null; }
  }
  if (!allowedStatuses.includes(response.status)) {
    throw new Error(`${label} returned HTTP ${response.status}; no data was overwritten.`);
  }
  return body;
}

export async function seedSamplePosts({
  env = process.env,
  args = process.argv.slice(2),
  fetchImpl = globalThis.fetch,
  log = (message: string) => console.log(message),
}: {
  env?: NodeJS.ProcessEnv;
  args?: string[];
  fetchImpl?: typeof globalThis.fetch;
  log?: (message: string) => void;
} = {}) {
  let userId: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--user-id" && args[index + 1]) userId = args[index + 1];
  }
  const config = validateSampleSeedConfig(env, userId);
  const headers = {
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  const adminUser = await requestJson(
    fetchImpl,
    `${config.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(config.userId)}`,
    { method: "GET", headers },
    "Verify staging Auth user",
  ) as { user?: { id?: string }; id?: string } | null;
  const verifiedUser = adminUser?.user ?? adminUser;
  if (verifiedUser?.id !== config.userId) {
    throw new Error("The requested Auth user could not be verified in the staging project.");
  }

  const posts = buildSamplePosts(config.userId);
  const inserted = await requestJson(
    fetchImpl,
    `${config.supabaseUrl}/rest/v1/posts`,
    {
      method: "POST",
      headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify(posts),
    },
    "Insert staging sample posts",
    [200, 201],
  );
  if (!Array.isArray(inserted) || inserted.length !== posts.length) {
    throw new Error("Staging sample-post insert returned an unexpected row count.");
  }
  log(`Inserted ${inserted.length} sample posts for the selected staging account using the General compatibility classification.`);
  return { inserted: inserted.length };
}

const isDirectRun = process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  seedSamplePosts().then(() => {
    console.log("Staging sample-post seeding completed.");
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : "Staging sample-post seeding failed.");
    process.exitCode = 1;
  });
}
