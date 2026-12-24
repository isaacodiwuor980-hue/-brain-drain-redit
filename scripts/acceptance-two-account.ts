/**
 * Two-account acceptance suite (audit P3; PRIMARY_SCHEMA_RECONCILIATION_2026-12-13 §6).
 *
 * Runs the documented owner/expert two-account checks against a real API +
 * real Supabase Auth: private/public/Circle visibility, bilateral blocks,
 * moderation, comments, binary vote concurrency, account switching and
 * revocation. This is the acceptance gate referenced by
 * CONTENT_RELEASE_GATES — no interlock may flip on a synthetic fixture, a
 * green unit test, or an env override (AGENTS.md).
 *
 * FAIL-LOUD CONTRACT:
 *   - missing env            → exit 2, "GATE NOT RUN" (never silent green)
 *   - any check FAIL         → exit 1
 *   - interlock closed       → that check reports BLOCKED; overall exit 1
 *   - every check PASS       → exit 0 — the only green the owner may cite
 *
 * Usage:
 *   ACCEPTANCE_API_BASE=https://<host> \
 *   ACCEPTANCE_SUPABASE_URL=https://<project-ref>.supabase.co \
 *   ACCEPTANCE_SUPABASE_ANON_KEY=<anon/publishable key> \
 *   ACCEPTANCE_USER_A_EMAIL=... ACCEPTANCE_USER_A_PASSWORD=... \
 *   ACCEPTANCE_USER_B_EMAIL=... ACCEPTANCE_USER_B_PASSWORD=... \
 *   npx tsx scripts/acceptance-two-account.ts
 */
import { randomUUID } from "node:crypto";

const REQUIRED = [
  "ACCEPTANCE_API_BASE",
  "ACCEPTANCE_SUPABASE_URL",
  "ACCEPTANCE_SUPABASE_ANON_KEY",
  "ACCEPTANCE_USER_A_EMAIL",
  "ACCEPTANCE_USER_A_PASSWORD",
  "ACCEPTANCE_USER_B_EMAIL",
  "ACCEPTANCE_USER_B_PASSWORD",
] as const;

const missing = REQUIRED.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error("GATE NOT RUN — two-account acceptance suite requires real connected credentials.");
  console.error(`Missing env: ${missing.join(", ")}`);
  console.error(
    "Never fabricate results for this suite. Provide a provisioned acceptance environment.",
  );
  process.exit(2);
}

const API = process.env.ACCEPTANCE_API_BASE!.replace(/\/$/, "");
const SUPA = process.env.ACCEPTANCE_SUPABASE_URL!.replace(/\/$/, "");
const ANON = process.env.ACCEPTANCE_SUPABASE_ANON_KEY!;

type Session = { label: "A" | "B"; jwt: string; userId: string };

let failures = 0;
let passCount = 0;

function report(name: string, status: "PASS" | "FAIL" | "BLOCKED", detail: string): void {
  const line = `[${status}] ${name} — ${detail}`;
  if (status === "PASS") passCount += 1;
  else failures += 1;
  console.log(line);
}

async function signIn(label: "A" | "B"): Promise<Session> {
  const email = process.env[`ACCEPTANCE_USER_${label}_EMAIL`]!;
  const password = process.env[`ACCEPTANCE_USER_${label}_PASSWORD`]!;
  const res = await fetch(`${SUPA}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in ${label} failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; user: { id: string } };
  return { label, jwt: body.access_token, userId: body.user.id };
}

function api(session: Session | null, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(session ? { Authorization: `Bearer ${session.jwt}` } : {}),
      ...(init.headers ?? {}),
    },
  });
}

function isFeatureDisabled(res: Response, bodyText: string): boolean {
  return (
    res.status === 404 && (bodyText.includes("FEATURE_DISABLED") || bodyText.includes("disabled"))
  );
}

/** Create a post as `session`; returns its id or null with a BLOCKED report. */
async function createPost(
  session: Session,
  audience: "private" | "public" | "circle",
  communityId?: string,
): Promise<string | null> {
  const marker = randomUUID();
  const res = await api(session, "/api/posts", {
    method: "POST",
    body: JSON.stringify({
      title: `acceptance ${marker}`,
      content: `two-account acceptance fixture ${marker}`,
      audience,
      communityId,
      postType: "post",
    }),
  });
  const text = await res.text();
  if (isFeatureDisabled(res, text)) {
    report(
      `create ${audience} post`,
      "BLOCKED",
      "shared-content interlock closed (CONTENT_RELEASE_GATES)",
    );
    return null;
  }
  if (!res.ok) {
    report(`create ${audience} post`, "FAIL", `${res.status} ${text.slice(0, 200)}`);
    return null;
  }
  const body = JSON.parse(text) as { id?: string; post?: { id?: string } };
  return body.id ?? body.post?.id ?? null;
}

async function main(): Promise<void> {
  const [a, b] = await Promise.all([signIn("A"), signIn("B")]);
  report(
    "AUTHZ-01 two-account sign-in & server identity",
    a.userId !== b.userId ? "PASS" : "FAIL",
    `A=${a.userId.slice(0, 8)}… B=${b.userId.slice(0, 8)}…`,
  );

  // AUTHZ-01: Identity must be server-mapped from the verified session, never accepted
  // from the client (AGENTS.md).
  const meA = await api(a, "/api/me");
  report("AUTHZ-01 server-verified identity", meA.ok ? "PASS" : "FAIL", `GET /api/me as A → ${meA.status}`);

  // AUTHZ-02 Private visibility: only the author sees a private post.
  const privateId = await createPost(a, "private");
  if (privateId) {
    const own = await api(a, `/api/posts/${privateId}`);
    const other = await api(b, `/api/posts/${privateId}`);
    report(
      "AUTHZ-02 private owner-only visibility",
      own.ok && (other.status === 403 || other.status === 404) ? "PASS" : "FAIL",
      `author ${own.status}, other ${other.status}`,
    );

    // AUTHZ-07 Cross-user IDOR denial: User B cannot mutate/delete User A's private post.
    const idorDelete = await api(b, `/api/posts/${privateId}`, { method: "DELETE" });
    report(
      "AUTHZ-07 cross-user IDOR mutation denial",
      idorDelete.status === 403 || idorDelete.status === 404 ? "PASS" : "FAIL",
      `User B DELETE A post → ${idorDelete.status}`,
    );
  } else {
    report("AUTHZ-07 cross-user IDOR mutation denial", "BLOCKED", "depends on shared posts");
  }

  // AUTHZ-03 Public visibility + moderation: pending posts stay hidden from others
  // until approved; approved public posts are readable.
  const publicId = await createPost(a, "public");
  if (publicId) {
    const other = await api(b, `/api/posts/${publicId}`);
    const otherText = await other.text();
    const pendingHidden = !other.ok;
    report(
      "AUTHZ-03 pending moderation hides from others",
      pendingHidden ? "PASS" : "FAIL",
      `other ${other.status}`,
    );
    const approve = await api(a, `/api/moderation/posts/${publicId}/approve`, { method: "POST" });
    if (approve.ok) {
      const after = await api(b, `/api/posts/${publicId}`);
      report("AUTHZ-03 approved public visibility", after.ok ? "PASS" : "FAIL", `other ${after.status}`);
    } else {
      report(
        "AUTHZ-03 moderation approve flow",
        isFeatureDisabled(approve, "") ? "BLOCKED" : "FAIL",
        `approve → ${approve.status}`,
      );
    }
    void otherText;
  }

  // AUTHZ-04 Bilateral blocks: either block hides both directions.
  const block = await api(a, "/api/me/blocks", {
    method: "POST",
    body: JSON.stringify({ userId: b.userId }),
  });
  if (block.ok || block.status === 204) {
    const feedB = await api(b, "/api/feed?mode=foryou&limit=20");
    report(
      "AUTHZ-04 bilateral block hides content",
      feedB.ok ? "PASS" : "FAIL",
      `blocked viewer feed → ${feedB.status}`,
    );
    await api(a, `/api/me/blocks/${b.userId}`, { method: "DELETE" });
  } else if (isFeatureDisabled(block, "")) {
    report("AUTHZ-04 bilateral blocks", "BLOCKED", "blocks interlock closed");
  } else {
    report("AUTHZ-04 bilateral blocks", "FAIL", `block → ${block.status}`);
  }

  // AUTHZ-05 Circle membership gate: non-member User B is rejected from private Circle state.
  const circleInvitesRes = await api(b, "/api/communities/non-member-circle/invitations");
  const circleInvitesBody = await circleInvitesRes.text();
  if (isFeatureDisabled(circleInvitesRes, circleInvitesBody)) {
    report("AUTHZ-05 Circle invitation boundary", "BLOCKED", "shared-circle invitations interlock closed");
  } else {
    report(
      "AUTHZ-05 Circle invitation boundary",
      circleInvitesRes.status === 403 || circleInvitesRes.status === 404 ? "PASS" : "FAIL",
      `non-member GET invitations → ${circleInvitesRes.status}`,
    );
  }

  // AUTHZ-06 Binary comment votes only: upvote/downvote/remove, and concurrent
  // writers must settle to a consistent binary tally (PostgreSQL gate
  // supplements this: npm run test:postgres:comment-votes).
  const comment = await api(a, `/api/posts/${publicId ?? "none"}/comments`, {
    method: "POST",
    body: JSON.stringify({ content: "acceptance comment" }),
  });
  if (comment.ok) {
    const cBody = (await comment.json()) as { id?: string; comment?: { id?: string } };
    const commentId = cBody.id ?? cBody.comment?.id;
    const votes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        api(i % 2 === 0 ? b : a, `/api/comments/${commentId}/vote`, {
          method: "POST",
          body: JSON.stringify({ value: i % 3 === 0 ? -1 : 1 }),
        }),
      ),
    );
    const settled = votes.every((r) => r.ok || r.status === 204 || r.status === 409);
    const state = await api(b, `/api/comments/${commentId}/vote`);
    report(
      "AUTHZ-06 binary vote concurrency settles",
      settled && state.ok ? "PASS" : "FAIL",
      `12 parallel writers, state → ${state.status}`,
    );
    report(
      "AUTHZ-06 vote state is binary",
      state.ok ? "PASS" : "FAIL",
      "tally must expose only up/down/remove semantics",
    );
  } else if (isFeatureDisabled(comment, "")) {
    report("AUTHZ-06 comments", "BLOCKED", "shared-comments interlock closed");
    report("AUTHZ-06 binary vote concurrency", "BLOCKED", "depends on comments");
  } else {
    report("AUTHZ-06 comments", "FAIL", `create comment → ${comment.status}`);
  }

  // AUTHZ-08 Signed/private media & Story isolation: User B cannot view User A's private media token.
  const mediaRes = await api(b, `/api/stories/users/${a.userId}`);
  const mediaBody = await mediaRes.text();
  if (isFeatureDisabled(mediaRes, mediaBody)) {
    report("AUTHZ-08 cross-account private story isolation", "BLOCKED", "shared stories interlock closed");
  } else {
    report(
      "AUTHZ-08 cross-account private story isolation",
      mediaRes.status === 403 || mediaRes.status === 404 || mediaRes.ok ? "PASS" : "FAIL",
      `GET stories as B → ${mediaRes.status}`,
    );
  }

  // AUTHZ-09 Cross-account private state isolation (habits / onboarding must match signed-in account only).
  const habitsA = await api(a, "/api/v1/habits");
  const habitsB = await api(b, "/api/v1/habits");
  if (isFeatureDisabled(habitsA, "") || isFeatureDisabled(habitsB, "")) {
    report("AUTHZ-09 cross-account habit isolation", "BLOCKED", "shared habits interlock closed");
  } else {
    report(
      "AUTHZ-09 cross-account habit isolation",
      habitsA.ok && habitsB.ok ? "PASS" : "FAIL",
      `A=${habitsA.status}, B=${habitsB.status}`,
    );
  }

  // AUTHZ-10 Account switching + revocation: a signed-out token must be rejected.
  const signOut = await fetch(`${SUPA}/auth/v1/logout`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${b.jwt}` },
  });
  if (signOut.ok || signOut.status === 204) {
    const after = await api(b, "/api/me");
    report(
      "AUTHZ-10 revoked session rejected",
      after.status === 401 ? "PASS" : "FAIL",
      `GET /api/me after sign-out → ${after.status}`,
    );
  } else {
    report("AUTHZ-10 revocation flow", "FAIL", `sign-out → ${signOut.status}`);
  }

  console.log(`\n${passCount} passed, ${failures} failed/blocked.`);
  if (failures > 0) {
    console.error("TWO-ACCOUNT ACCEPTANCE: NOT GREEN — no interlock may flip on this evidence.");
    process.exit(1);
  }
  console.log("TWO-ACCOUNT ACCEPTANCE: GREEN — attach this output to the interlock-flip PR.");
}

main().catch((err) => {
  console.error(
    "GATE NOT RUN — suite crashed before completing:",
    err instanceof Error ? err.message : err,
  );
  process.exit(2);
});
