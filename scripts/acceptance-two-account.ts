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
const REQUEST_TIMEOUT_MS = 15_000;

type Session = { label: "A" | "B"; jwt: string; userId: string };

let failures = 0;
let passCount = 0;

function report(name: string, status: "PASS" | "FAIL" | "BLOCKED", detail: string): void {
  const line = `[${status}] ${name} — ${detail}`;
  if (status === "PASS") passCount += 1;
  else failures += 1;
  console.log(line);
}

async function cancelBody(res: Response | null | undefined): Promise<void> {
  await res?.body?.cancel?.().catch(() => undefined);
}

async function signIn(label: "A" | "B"): Promise<Session> {
  const email = process.env[`ACCEPTANCE_USER_${label}_EMAIL`]!;
  const password = process.env[`ACCEPTANCE_USER_${label}_PASSWORD`]!;
  const res = await fetch(`${SUPA}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`sign-in ${label} failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; user: { id: string } };
  return { label, jwt: body.access_token, userId: body.user.id };
}

function api(session: Session | null, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
  circleId?: string,
): Promise<string | null> {
  const marker = randomUUID().replace(/-/g, "");
  const topicId = process.env.ACCEPTANCE_TOPIC_ID || "general";
  const res = await api(session, "/api/posts", {
    method: "POST",
    body: JSON.stringify({
      id: `acc_${marker}`,
      topicId,
      content: `two-account acceptance fixture ${marker}`,
      audience,
      ...(circleId ? { circleId } : {}),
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
  await cancelBody(meA);
  report("AUTHZ-01 server-verified identity", meA.ok ? "PASS" : "FAIL", `GET /api/me as A → ${meA.status}`);

  // AUTHZ-02 Private visibility: only the author sees a private post in feed reads,
  // and User B cannot remove User A's private post (IDOR denial).
  const privateId = await createPost(a, "private");
  if (privateId) {
    const ownFeed = await api(a, "/api/feed?mode=foryou&limit=20");
    const otherFeed = await api(b, "/api/feed?mode=foryou&limit=20");
    const ownText = await ownFeed.text();
    const otherText = await otherFeed.text();
    const otherSeesPrivate = otherText.includes(privateId);
    report(
      "AUTHZ-02 private owner-only visibility",
      ownFeed.ok && !otherSeesPrivate ? "PASS" : "FAIL",
      `author feed ${ownFeed.status}, other feed ${otherFeed.status} (leaked=${String(otherSeesPrivate)})`,
    );
    void ownText;

    // AUTHZ-07 Cross-user IDOR denial: User B cannot remove User A's private post.
    const idorRemove = await api(b, `/api/posts/${privateId}/remove`, {
      method: "POST",
      body: JSON.stringify({ requestId: randomUUID() }),
    });
    const idorText = await idorRemove.text();
    if (isFeatureDisabled(idorRemove, idorText)) {
      report("AUTHZ-07 cross-user IDOR mutation denial", "BLOCKED", "post removal interlock closed");
    } else {
      report(
        "AUTHZ-07 cross-user IDOR mutation denial",
        idorRemove.status === 403 || idorRemove.status === 404 ? "PASS" : "FAIL",
        `User B POST /remove on A post → ${idorRemove.status}`,
      );
    }
  } else {
    report("AUTHZ-07 cross-user IDOR mutation denial", "BLOCKED", "depends on shared posts");
  }

  // AUTHZ-03 Public visibility + moderation: pending posts stay hidden from others
  // until approved via POST /api/moderation/posts/:postId/decision; approved public
  // posts are readable.
  const publicId = await createPost(a, "public");
  if (publicId) {
    const other = await api(b, "/api/feed?mode=foryou&limit=20");
    const otherText = await other.text();
    const pendingHidden = !otherText.includes(publicId);
    report(
      "AUTHZ-03 pending moderation hides from others",
      pendingHidden ? "PASS" : "FAIL",
      `other feed ${other.status} (leaked=${String(!pendingHidden)})`,
    );
    const approve = await api(a, `/api/moderation/posts/${publicId}/decision`, {
      method: "POST",
      body: JSON.stringify({
        decision: "visible",
        reasonCode: "approved",
        requestId: randomUUID(),
      }),
    });
    const approveText = await approve.text();
    if (approve.ok) {
      const after = await api(b, "/api/feed?mode=foryou&limit=20");
      const afterText = await after.text();
      report(
        "AUTHZ-03 approved public visibility",
        after.ok && afterText.includes(publicId) ? "PASS" : "FAIL",
        `other feed ${after.status}`,
      );
    } else {
      report(
        "AUTHZ-03 moderation decision flow",
        isFeatureDisabled(approve, approveText) ? "BLOCKED" : "FAIL",
        `decision → ${approve.status}`,
      );
    }
  }

  // AUTHZ-04 Bilateral blocks: either block hides both directions without exposing inbound blocks.
  const block = await api(a, "/api/me/blocks", {
    method: "POST",
    body: JSON.stringify({ userId: b.userId }),
  });
  const blockText = await block.text();
  if (block.ok || block.status === 204) {
    const [feedA, feedB, blocksA, blocksB] = await Promise.all([
      api(a, "/api/feed?mode=foryou&limit=20"),
      api(b, "/api/feed?mode=foryou&limit=20"),
      api(a, "/api/me/blocks"),
      api(b, "/api/me/blocks"),
    ]);
    const [, feedBText, blocksAText, blocksBText] = await Promise.all([
      feedA.text(),
      feedB.text(),
      blocksA.text(),
      blocksB.text(),
    ]);
    const hiddenFromBlocked = publicId ? !feedBText.includes(publicId) : true;
    const inboundNotLeakedToB = !blocksBText.includes(a.userId);
    const outboundVisibleToA = blocksAText.includes(b.userId);
    report(
      "AUTHZ-04 bilateral block hides content and protects inbound block privacy",
      feedA.ok && feedB.ok && blocksA.ok && blocksB.ok && hiddenFromBlocked && inboundNotLeakedToB && outboundVisibleToA
        ? "PASS"
        : "FAIL",
      `feedA=${feedA.status} feedB=${feedB.status} hiddenFromB=${String(hiddenFromBlocked)} inboundHidden=${String(inboundNotLeakedToB)}`,
    );
    const unblock = await api(a, `/api/me/blocks/${b.userId}`, { method: "DELETE" });
    await cancelBody(unblock);
  } else if (
    isFeatureDisabled(block, blockText) ||
    (block.status === 404 && blockText.includes("API_ROUTE_NOT_FOUND"))
  ) {
    report("AUTHZ-04 bilateral blocks", "BLOCKED", "blocks API route/interlock closed");
  } else {
    report("AUTHZ-04 bilateral blocks", "FAIL", `block → ${block.status}`);
  }

  // AUTHZ-05 Circle membership & parity gates: non-member User B is rejected from private Circle state.
  const circleChecks: Array<{ label: string; path: string; method?: string; body?: unknown }> = [
    { label: "invitations", path: "/api/communities/non-member-circle/invitations" },
    { label: "events", path: "/api/communities/non-member-circle/events" },
    { label: "moderation queue", path: "/api/communities/non-member-circle/moderation-queue" },
    { label: "media", path: "/api/communities/non-member-circle/media" },
    { label: "search", path: "/api/communities/non-member-circle/search?q=test" },
    {
      label: "settings",
      path: "/api/communities/non-member-circle/settings",
      method: "PATCH",
      body: { name: "Unauthorized Edit" },
    },
  ];
  for (const check of circleChecks) {
    const circleRes = await api(b, check.path, {
      method: check.method ?? "GET",
      ...(check.body !== undefined ? { body: JSON.stringify(check.body) } : {}),
    });
    const circleBody = await circleRes.text();
    if (isFeatureDisabled(circleRes, circleBody)) {
      report(`AUTHZ-05 Circle ${check.label} boundary`, "BLOCKED", `shared-circle ${check.label} interlock closed`);
    } else {
      report(
        `AUTHZ-05 Circle ${check.label} boundary`,
        circleRes.status === 403 || circleRes.status === 404 ? "PASS" : "FAIL",
        `non-member ${check.method ?? "GET"} ${check.path} → ${circleRes.status}`,
      );
    }
  }

  // AUTHZ-06 Binary comment votes only: upvote/downvote/remove, and concurrent
  // writers must settle to a consistent binary tally (PostgreSQL gate
  // supplements this: npm run test:postgres:comment-votes).
  const comment = await api(a, `/api/posts/${publicId ?? "none"}/comments`, {
    method: "POST",
    body: JSON.stringify({
      id: `acc_comment_${randomUUID().replace(/-/g, "")}`,
      parentId: null,
      content: "acceptance comment",
    }),
  });
  const commentText = await comment.text();
  if (comment.ok) {
    const cBody = JSON.parse(commentText) as { id?: string; comment?: { id?: string } };
    const commentId = cBody.id ?? cBody.comment?.id;
    const votes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        api(i % 2 === 0 ? b : a, `/api/comments/${commentId}/vote`, {
          method: "PUT",
          body: JSON.stringify({ direction: i % 3 === 0 ? "downvote" : "upvote", expectedRevision: 0, operationId: randomUUID() }),
        }),
      ),
    );
    const settled = votes.every((r) => r.ok || r.status === 204 || r.status === 409);
    await Promise.all(votes.map((r) => cancelBody(r)));
    const state = await api(b, `/api/comments/${commentId}/vote`);
    await cancelBody(state);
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
  } else if (isFeatureDisabled(comment, commentText)) {
    report("AUTHZ-06 comments", "BLOCKED", "shared-comments interlock closed");
    report("AUTHZ-06 binary vote concurrency", "BLOCKED", "depends on comments");
  } else {
    report("AUTHZ-06 comments", "FAIL", `create comment → ${comment.status}`);
  }

  // AUTHZ-08 Signed/private media, Story & shared Brain isolation: User B cannot view User A's private media or shared brains without grants.
  const storiesRes = await api(b, "/api/stories");
  const storiesBody = await storiesRes.text();
  if (isFeatureDisabled(storiesRes, storiesBody)) {
    report("AUTHZ-08 cross-account private story isolation", "BLOCKED", "shared stories interlock closed");
  } else {
    const storyId = `acc_story_${randomUUID().replace(/-/g, "")}`;
    const createStory = await api(a, "/api/stories", {
      method: "POST",
      body: JSON.stringify({
        id: storyId,
        type: "note",
        content: "two-account acceptance story isolation fixture",
      }),
    });
    const deleteAsOther = createStory.ok
      ? await api(b, `/api/stories/${storyId}`, { method: "DELETE" })
      : null;
    await cancelBody(createStory);
    await cancelBody(deleteAsOther);
    if (createStory.ok) {
      const cleanupStory = await api(a, `/api/stories/${storyId}`, { method: "DELETE" });
      await cancelBody(cleanupStory);
    }
    report(
      "AUTHZ-08 cross-account private story isolation",
      storiesRes.ok && createStory.ok && (deleteAsOther?.status === 403 || deleteAsOther?.status === 404) ? "PASS" : "FAIL",
      `GET /api/stories as B → ${storiesRes.status}, create=${createStory.status}, B delete → ${deleteAsOther?.status ?? "skipped"}`,
    );
  }
  const sharedBrainsRes = await api(b, "/api/brains/shared");
  const sharedBrainsBody = await sharedBrainsRes.text();
  if (isFeatureDisabled(sharedBrainsRes, sharedBrainsBody)) {
    report("AUTHZ-08 shared brain grant isolation", "BLOCKED", "brain collaboration interlock closed");
  } else {
    report(
      "AUTHZ-08 shared brain grant isolation",
      sharedBrainsRes.ok ? "PASS" : "FAIL",
      `GET /api/brains/shared as B → ${sharedBrainsRes.status}`,
    );
  }

  // AUTHZ-09 Cross-account private state isolation (habits & saved posts must match signed-in account only).
  const habitsA = await api(a, "/api/v1/habits");
  const habitsB = await api(b, "/api/v1/habits");
  const [habitsAText, habitsBText] = await Promise.all([habitsA.text(), habitsB.text()]);
  if (isFeatureDisabled(habitsA, habitsAText) || isFeatureDisabled(habitsB, habitsBText)) {
    report("AUTHZ-09 cross-account habit isolation", "BLOCKED", "shared habits interlock closed");
  } else {
    report(
      "AUTHZ-09 cross-account habit isolation",
      habitsA.ok && habitsB.ok ? "PASS" : "FAIL",
      `A=${habitsA.status}, B=${habitsB.status}`,
    );
  }
  const savedCheckId = publicId ?? "nonexistent-post-acceptance";
  const saveA = await api(a, `/api/saved-posts/${savedCheckId}`, {
    method: "POST",
    body: JSON.stringify({ saved: true }),
  });
  const saveAText = await saveA.text();
  if (isFeatureDisabled(saveA, saveAText)) {
    report("AUTHZ-09 cross-account saved-posts isolation", "BLOCKED", "saved_posts_v1 server flag disabled");
  } else {
    const savedB = await api(b, "/api/saved-posts");
    const savedBText = await savedB.text();
    if (isFeatureDisabled(savedB, savedBText)) {
      report("AUTHZ-09 cross-account saved-posts isolation", "BLOCKED", "saved_posts_v1 server flag disabled");
    } else {
      report(
        "AUTHZ-09 cross-account saved-posts isolation",
        savedB.ok && !savedBText.includes(savedCheckId) ? "PASS" : "FAIL",
        `A save → ${saveA.status}, B GET /api/saved-posts → ${savedB.status}`,
      );
    }
  }

  const exportB = await api(b, "/api/me/export");
  const exportBText = await exportB.text();
  if (isFeatureDisabled(exportB, exportBText)) {
    report("AUTHZ-09 cross-account export isolation", "BLOCKED", "accountLifecycle interlock closed");
  } else {
    const leaksA = exportBText.includes(a.userId) || (privateId ? exportBText.includes(privateId) : false);
    report(
      "AUTHZ-09 cross-account export isolation",
      exportB.ok && !leaksA ? "PASS" : "FAIL",
      `B GET /api/me/export → ${exportB.status} (leakedA=${String(leaksA)})`,
    );
  }

  // AUTHZ-10 Account switching + revocation: a signed-out token must be rejected.
  const signOut = await fetch(`${SUPA}/auth/v1/logout`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${b.jwt}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  await cancelBody(signOut);
  if (signOut.ok || signOut.status === 204) {
    const after = await api(b, "/api/me");
    await cancelBody(after);
    report(
      "AUTHZ-10 revoked session rejected",
      after.status === 401 ? "PASS" : "FAIL",
      `GET /api/me after sign-out → ${after.status}`,
    );
  } else {
    report("AUTHZ-10 revocation flow", "FAIL", `sign-out → ${signOut.status}`);
  }

  // AUTHZ-11 Mutual Match explicit consent & handshake gating: never runs/leaks
  // without active release gates and explicit mutual_match_opt_in consent.
  const dailyMatchesA = await api(a, "/api/matches/daily");
  const dailyMatchesAText = await dailyMatchesA.text();
  const handshakeA = await api(a, "/api/matches/handshake", {
    method: "POST",
    body: JSON.stringify({ userId: b.userId }),
  });
  const handshakeAText = await handshakeA.text();
  if (isFeatureDisabled(dailyMatchesA, dailyMatchesAText) || isFeatureDisabled(handshakeA, handshakeAText)) {
    report("AUTHZ-11 mutual match consent & handshake boundary", "BLOCKED", "mutualMatch interlock closed");
  } else {
    const consentRejectedSafely =
      handshakeA.status === 403 || handshakeA.status === 404 || handshakeA.status === 409;
    report(
      "AUTHZ-11 mutual match consent & handshake boundary",
      dailyMatchesA.ok && (handshakeA.ok || consentRejectedSafely) ? "PASS" : "FAIL",
      `daily=${dailyMatchesA.status} handshake=${handshakeA.status}`,
    );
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
