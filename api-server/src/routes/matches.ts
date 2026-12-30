/**
 * Mutual-match API — deterministic ranking, zero AI cost.
 *
 * Three endpoints, all behind the full house gate chain (source approval →
 * auth → mapped identity → server feature flag):
 *
 *   GET  /matches/daily   — top N mutual matches: indexed candidate pool
 *                           (offers/needs overlap, H3 rings, bilateral
 *                           block exclusion in SQL) scored in TypeScript by
 *                           lib/mutual-match/score.ts.
 *   POST /matches/geo     — stores H3 res-6/res-8 cells from a one-time
 *                           browser geolocation opt-in. Raw coordinates are
 *                           converted here and NEVER stored or echoed.
 *   POST /matches/activity — increments one chronotype histogram bucket.
 *
 * Privacy: the daily response carries only public profile fields, the
 * aggregate score/breakdown, matched tags, a rounded distance and the
 * explain-match reasons. Raw signals (comm_vector, H3 cells, histograms,
 * trust_score) never leave the server.
 */

import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { normalizeCommVector } from "../lib/stylometry";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";
import {
  computeMatchScore,
  withCustomers,
  explainMatch,
  normalizeBfi10,
  type MatchInputs,
  type OceanTraits,
} from "../../../lib/mutual-match/score";
import { cleanDna, cleanLanguages, DNA_VERSION, MAX_LANGUAGES, type MatchPreferences } from "../../../lib/mutual-match/preferences";
import { canonicalTags, tagVariants } from "../../../lib/mutual-match/tags";
import { normalizeHistogram } from "../../../lib/mutual-match/activity";
import {
  cellsFromLatLng,
  distanceMetersRes8,
  gridDistanceRes8,
  localRingRes6,
  localRingRes8,
} from "../../../lib/mutual-match/proximity";

const router: IRouter = Router();

/** Source-owned interlock + environment flag; DB flag checked downstream. */
function requireMutualMatchRelease(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.mutualMatch || !config.features.mutualMatchEnabled) {
    res.status(404).json({ error: "Mutual matching is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}

const requireMutualMatchServerFeature = requireServerFeature("mutual_match_v1");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Scoring pool fetched from the candidate RPC (SQL clamps at 500). */
const CANDIDATE_POOL = 200;
/** Personality fetch chunk — keeps PostgREST `in.(…)` URLs bounded. */
const PERSONALITY_CHUNK = 50;

const SIGNAL_COLUMNS =
  "id,username,display_name,avatar_url,offers_tags,needs_tags,h3_res8,h3_res6,comm_vector,hourly_activity,trust_score,mutual_match_opt_in";

const GeoSchema = z.object({ lat: z.number(), lng: z.number() }).strict();
const ActivitySchema = z.object({ hour: z.number().int().min(0).max(23) }).strict();
const HandshakeSchema = z.object({ userId: z.string().regex(UUID, "invalid user id") }).strict();

/**
 * Per-candidate handshake state on daily results. Four values, no trust
 * numbers: "none" offers Confirm, "pending_mine" is the caller's request
 * awaiting the other side, "pending_theirs" is a request the other side
 * already sent (the click that confirms), "confirmed" is settled (+0.05
 * trust on both sides, already applied — never serialized here).
 */
export type HandshakeState = "none" | "pending_mine" | "pending_theirs" | "confirmed";

interface SignalRow {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  offers_tags: unknown;
  needs_tags: unknown;
  h3_res8: string | null;
  h3_res6: string | null;
  comm_vector: unknown;
  hourly_activity: unknown;
  trust_score: unknown;
  mutual_match_opt_in: boolean;
}

interface PersonalityRow {
  user_id: string;
  openness: unknown;
  conscientiousness: unknown;
  extraversion: unknown;
  agreeableness: unknown;
  neuroticism: unknown;
}

function asTagArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function asTrust(value: unknown): number {
  const numeric = typeof value === "string" ? Number(value) : value;
  return typeof numeric === "number" ? Number(numeric) : 0.5;
}

function latestOcean(row: PersonalityRow | undefined): OceanTraits | null {
  if (!row) return null;
  return normalizeBfi10({
    openness: Number(row.openness),
    conscientiousness: Number(row.conscientiousness),
    extraversion: Number(row.extraversion),
    agreeableness: Number(row.agreeableness),
    neuroticism: Number(row.neuroticism),
  });
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function inFilter(ids: string[]): string {
  return "in.(" + ids.map((id) => `"${id}"`).join(",") + ")";
}

/**
 * GET /matches/daily — ranked mutual matches for the caller.
 *
 * Flow: caller signals + personality in parallel → indexed candidate RPC
 * (fail-closed 503 on any failure: block enforcement lives there) → rows +
 * personality chunks → pure-TS scoring → deterministic sort → top N.
 */
router.get(
  "/matches/daily",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 10 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
      res.status(400).json({ error: "Invalid limit" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Matching service unavailable" });
      return;
    }

    const me = req.mappedUserId!;
    try {
      const [caller, callerPersonality] = await Promise.all([
        supabase.getOne<SignalRow>("profiles", {
          select: SIGNAL_COLUMNS,
          filters: { id: `eq.${me}` },
        }),
        // Personality only refines the ranking. A database without the table
        // (or a failed read) must score as neutral, never break matching.
        supabase.getOne<PersonalityRow>("personality_results", {
          select: "user_id,openness,conscientiousness,extraversion,agreeableness,neuroticism",
          filters: { user_id: `eq.${me}` },
          order: { column: "created_at", ascending: false },
        }).catch(() => null),
      ]);

      if (caller?.mutual_match_opt_in !== true) {
        res.status(403).json({ error: "Enable mutual matching in Privacy settings first", code: "MATCHING_CONSENT_REQUIRED" });
        return;
      }

      const ring6 = localRingRes6(caller?.h3_res6 ?? null);
      const ring8 = localRingRes8(caller?.h3_res8 ?? null);

      // The candidate RPC is the fail-closed boundary: it enforces
      // discoverability and bilateral user_blocks exclusion, so any failure
      // here must refuse to serve rather than rank an unverified pool.
      let candidateIds: string[];
      try {
        const ids = await supabase.rpc<unknown>("mutual_match_candidates_v2", {
          p_uid: me,
          p_offer_variants: tagVariants(asTagArray(caller?.offers_tags)),
          p_need_variants: tagVariants(asTagArray(caller?.needs_tags)),
          p_ring6: ring6,
          p_ring8: ring8,
          p_limit: CANDIDATE_POOL,
        });
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !UUID.test(id))) {
          throw new Error("Candidate RPC returned an unexpected payload");
        }
        candidateIds = ids as string[];
      } catch (error) {
        req.log?.warn?.(
          { err: error instanceof Error ? error.message : String(error) },
          "Mutual-match candidate lookup failed",
        );
        res.status(503).json({ error: "Matching candidates unavailable" });
        return;
      }

      if (candidateIds.length === 0) {
        res.json({ matches: [], source: "supabase", generatedAt: new Date().toISOString() });
        return;
      }

      const [rows, oceanByUser, preferences] = await Promise.all([
        supabase.get<SignalRow>("profiles", {
          select: SIGNAL_COLUMNS,
          filters: { id: inFilter(candidateIds), is_discoverable: "eq.true", mutual_match_opt_in: "eq.true" },
          limit: CANDIDATE_POOL,
        }),
        fetchOceans(candidateIds),
        fetchPreferences([me, ...candidateIds]),
      ]);
      // oceanByUser maps every fetched user to traits or null (neutral);
      // missing key → no personality row → also neutral.

      const myOcean = latestOcean(callerPersonality ?? undefined);
      const myComm = normalizeCommVector(caller?.comm_vector ?? null);
      const myHourly = normalizeHistogram(caller?.hourly_activity ?? null);
      const myOffers = canonicalTags(asTagArray(caller?.offers_tags));
      const myNeeds = canonicalTags(asTagArray(caller?.needs_tags));
      const myTrust = asTrust(caller?.trust_score ?? 0.5);
      const myH3 = caller?.h3_res8 ?? null;

      const matches = rows.map((row) => {
        const h3GridDistance =
          myH3 && row.h3_res8 ? gridDistanceRes8(myH3, row.h3_res8) : null;
        const theirOffers = canonicalTags(asTagArray(row.offers_tags));
        const theirNeeds = canonicalTags(asTagArray(row.needs_tags));
        const inputs: MatchInputs = {
          myOffers,
          myNeeds,
          theirOffers,
          theirNeeds,
          myOcean,
          theirOcean: oceanByUser.get(row.id) ?? null,
          myCommVector: myComm,
          theirCommVector: normalizeCommVector(row.comm_vector),
          myHourlyActivity: myHourly,
          theirHourlyActivity: normalizeHistogram(row.hourly_activity),
          myH3Res8: myH3,
          theirH3Res8: row.h3_res8 ?? null,
          h3GridDistance,
          sameRegion: Boolean(caller?.h3_res6 && caller.h3_res6 === row.h3_res6),
          myTrust,
          theirTrust: asTrust(row.trust_score),
          myLanguages: preferences.get(me)?.languages,
          theirLanguages: preferences.get(row.id)?.languages,
          myDna: preferences.get(me)?.dna,
          theirDna: preferences.get(row.id)?.dna,
        };
        const result = computeMatchScore(inputs);
        const exchange = withCustomers(myOffers, myNeeds, theirOffers, theirNeeds);
        const metres =
          myH3 && row.h3_res8 ? distanceMetersRes8(myH3, row.h3_res8) : null;
        const displayName = row.display_name?.trim() || row.username;
        return {
          userId: row.id,
          username: row.username,
          displayName,
          avatarUrl: row.avatar_url || null,
          score: result.score,
          breakdown: result.breakdown,
          isMutual: result.isMutual,
          matchedTags: result.matchedTags,
          youGet: myNeeds.filter((tag) => exchange.theirOffers.includes(tag)),
          theyGet: theirNeeds.filter((tag) => exchange.myOffers.includes(tag)),
          distanceMeters: metres === null ? null : Math.round(metres / 100) * 100,
          reasons: explainMatch(result, displayName),
        };
      });

      // Mutual benefit first: two-way, then one-way, then nearby with no
      // exchange; within each, score then userId.
      const benefit = (m: (typeof matches)[number]) => Number(m.youGet.length > 0) + Number(m.theyGet.length > 0);
      matches.sort((a, b) => {
        if (benefit(b) !== benefit(a)) return benefit(b) - benefit(a);
        if (b.score !== a.score) return b.score - a.score;
        return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
      });

      const top = matches.slice(0, limit);
      // Fail-soft by design: handshake read trouble degrades rows to "none"
      // (button still offers Confirm) instead of failing the ranking. The
      // Cache-Control: no-store set by requireMutualMatchRelease keeps this
      // per-user state out of intermediate caches.
      const handshakes = await fetchHandshakeStates(
        me,
        top.map((match) => match.userId),
        req.log,
      );
      res.json({
        matches: top.map((match) => ({
          ...match,
          handshake: handshakes.get(match.userId) ?? "none",
        })),
        source: "supabase",
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof SupabaseError) {
        req.log?.error?.({ status: error.status }, "Mutual-match daily read failed");
        res.status(502).json({ error: "Matching data unavailable" });
        return;
      }
      req.log?.error?.({ err: error instanceof Error ? error.message : String(error) },
        "Unexpected mutual-match failure");
      res.status(500).json({ error: "Unexpected matching failure" });
    }
  },
);

interface PreferenceRow {
  user_id: string;
  languages: unknown;
  dna: unknown;
  dna_version: string | null;
}

function toPreferences(row: PreferenceRow): MatchPreferences {
  return {
    languages: cleanLanguages(row.languages),
    // Answers to an older set of questions are not comparable.
    dna: row.dna_version === DNA_VERSION ? cleanDna(row.dna) : {},
  };
}

/** Optional signals: an unreadable table ranks everyone as if nobody filled it in. */
async function fetchPreferences(ids: string[]): Promise<Map<string, MatchPreferences>> {
  const results = await Promise.all(
    chunk(ids, PERSONALITY_CHUNK).map((part) =>
      supabase.get<PreferenceRow>("match_preferences", {
        select: "user_id,languages,dna,dna_version",
        filters: { user_id: inFilter(part) },
        limit: part.length,
      }).catch((): PreferenceRow[] => []),
    ),
  );
  const byUser = new Map<string, MatchPreferences>();
  for (const rows of results) {
    for (const row of rows ?? []) byUser.set(row.user_id, toPreferences(row));
  }
  return byUser;
}

/** Latest BFI-10 row per candidate; corrupt latest rows stay null (neutral). */
async function fetchOceans(ids: string[]): Promise<Map<string, OceanTraits | null>> {
  const oceans = new Map<string, OceanTraits | null>();
  // Same rule as the caller's own row: unreadable personality is neutral.
  const results = await Promise.all(
    chunk(ids, PERSONALITY_CHUNK).map((part) =>
      supabase.get<PersonalityRow>("personality_results", {
        select:
          "user_id,openness,conscientiousness,extraversion,agreeableness,neuroticism",
        filters: { user_id: inFilter(part) },
        order: { column: "created_at", ascending: false },
        limit: 500,
      }).catch((): PersonalityRow[] => []),
    ),
  );
  for (const rows of results) {
    for (const row of rows) {
      // created_at DESC: the first occurrence per user is the latest test.
      if (oceans.has(row.user_id)) continue;
      oceans.set(row.user_id, latestOcean(row));
    }
  }
  return oceans;
}

interface HandshakeRow {
  user_low_id: string;
  user_high_id: string;
  initiated_by: string;
  status: string;
}

/**
 * Handshake state per candidate for the daily list — bidirectional pair
 * filter (the normalized row may store the caller on either side).
 * Fail-soft: any read failure logs and returns an empty map, so every row
 * degrades to "none" rather than taking the whole ranking response down.
 */
async function fetchHandshakeStates(
  callerId: string,
  candidateIds: string[],
  log?: { error?: (obj: unknown, msg: string) => void } | null,
): Promise<Map<string, HandshakeState>> {
  const states = new Map<string, HandshakeState>();
  if (candidateIds.length === 0) return states;
  const inPart = inFilter(candidateIds);
  try {
    const rows = await supabase.get<HandshakeRow>("mutual_handshakes", {
      select: "user_low_id,user_high_id,initiated_by,status",
      filters: {
        or:
          `(and(user_low_id.eq.${callerId},user_high_id.${inPart}),` +
          `and(user_high_id.eq.${callerId},user_low_id.${inPart}))`,
      },
      limit: candidateIds.length,
    });
    for (const row of rows) {
      const otherId = row.user_low_id === callerId ? row.user_high_id
        : row.user_high_id === callerId ? row.user_low_id
        : null;
      if (!otherId) continue;
      if (row.status === "confirmed") {
        states.set(otherId, "confirmed");
      } else {
        states.set(otherId, row.initiated_by === callerId ? "pending_mine" : "pending_theirs");
      }
    }
  } catch (error) {
    log?.error?.(
      { err: error instanceof Error ? error.message : String(error) },
      "Handshake state read failed; serving none",
    );
  }
  return states;
}

/**
 * POST /matches/geo — convert a one-time geolocation opt-in to H3 cells.
 * The browser sends raw coordinates once; only the two cell strings are
 * persisted and echoed back. Never store or reflect lat/lng.
 */
router.post(
  "/matches/geo",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    const parsed = GeoSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid coordinates", code: "INVALID_COORDINATES" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Matching service unavailable" });
      return;
    }
    let consent: { mutual_match_opt_in: boolean } | null;
    try {
      consent = await supabase.getOne<{ mutual_match_opt_in: boolean }>("profiles", {
        select: "mutual_match_opt_in",
        filters: { id: `eq.${req.mappedUserId!}` },
      });
    } catch (error) {
      if (error instanceof SupabaseError) {
        res.status(502).json({ error: "Consent status could not be verified" });
        return;
      }
      throw error;
    }
    if (consent?.mutual_match_opt_in !== true) {
      res.status(403).json({ error: "Enable mutual matching before sharing approximate location", code: "MATCHING_CONSENT_REQUIRED" });
      return;
    }
    const cells = cellsFromLatLng(parsed.data.lat, parsed.data.lng);
    if (!cells) {
      res.status(400).json({ error: "Invalid coordinates", code: "INVALID_COORDINATES" });
      return;
    }
    try {
      const updated = await supabase.updateMatchingIds<Record<string, unknown>>(
        "profiles",
        { id: req.mappedUserId! },
        { h3_res8: cells.res8, h3_res6: cells.res6 },
      );
      if (updated.length === 0) {
        res.status(409).json({ error: "Create your profile first", code: "PROFILE_REQUIRED" });
        return;
      }
      res.json({ source: "supabase", cells: { res8: cells.res8, res6: cells.res6 } });
    } catch (error) {
      if (error instanceof SupabaseError) {
        req.log?.error?.({ status: error.status }, "Mutual-match geo write failed");
        res.status(502).json({ error: "Location could not be saved" });
        return;
      }
      throw error;
    }
  },
);

/**
 * POST /matches/activity — bump one chronotype bucket for the current
 * UTC hour (client-supplied but strictly bounded 0..23; the bucket only
 * affects the caller's own signal).
 */
router.post(
  "/matches/activity",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    const parsed = ActivitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid hour", code: "INVALID_HOUR" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Matching service unavailable" });
      return;
    }
    let consent: { mutual_match_opt_in: boolean } | null;
    try {
      consent = await supabase.getOne<{ mutual_match_opt_in: boolean }>("profiles", {
        select: "mutual_match_opt_in",
        filters: { id: `eq.${req.mappedUserId!}` },
      });
    } catch (error) {
      if (error instanceof SupabaseError) {
        res.status(502).json({ error: "Consent status could not be verified" });
        return;
      }
      throw error;
    }
    if (consent?.mutual_match_opt_in !== true) {
      res.status(403).json({ error: "Enable mutual matching before sharing activity rhythm", code: "MATCHING_CONSENT_REQUIRED" });
      return;
    }
    try {
      const bumped = await supabase.rpc<unknown>("bump_hourly_activity", {
        p_uid: req.mappedUserId,
        p_hour: parsed.data.hour,
      });
      if (bumped === false) {
        res.status(409).json({ error: "Create your profile first", code: "PROFILE_REQUIRED" });
        return;
      }
      if (bumped !== true) {
        res.status(502).json({ error: "Activity could not be confirmed" });
        return;
      }
      res.json({ ok: true, source: "supabase" });
    } catch (error) {
      if (error instanceof SupabaseError) {
        req.log?.error?.({ status: error.status }, "Mutual-match activity write failed");
        res.status(502).json({ error: "Activity could not be recorded" });
        return;
      }
      throw error;
    }
  },
);

/**
 * POST /matches/handshake — bilateral "Confirm Mutual Help" (Phase 3).
 *
 * Gate chain mirrors the rest of the module (404 shippable-config first,
 * so a gate-off deployment stays entirely dark), then maps the request
 * through mutual_handshake_v1:
 *   initiated / already_pending -> 200 {status:"initiated"}   (other side must click)
 *   confirmed                   -> 200 {status:"confirmed"}   (trust moved +0.05 both sides, cap 1.0)
 *   already_confirmed           -> 200 {status:"already_confirmed"} (idempotent)
 *   blocked (either direction)  -> 403 {code:"HANDSHAKE_BLOCKED"}
 * trust_score itself is never serialized — the delta lives only in profiles.
 */
router.post(
  "/matches/handshake",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    const parsed = HandshakeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid handshake request", code: "INVALID_HANDSHAKE" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Matching service unavailable" });
      return;
    }

    const me = req.mappedUserId!;
    const { userId: otherId } = parsed.data;
    if (otherId.toLowerCase() === me) {
      res.status(400).json({ error: "Cannot confirm mutual help with yourself", code: "INVALID_HANDSHAKE" });
      return;
    }

    try {
      // Both profiles must exist: the caller needs one to reach the mapped
      // identity, and the counterparty check keeps the RPC's FK asserts from
      // ever firing (profiles.id references auth.users).
      const [callerProfile, otherProfile] = await Promise.all([
        supabase.getOne<{ id: string; mutual_match_opt_in: boolean }>("profiles", {
          select: "id,mutual_match_opt_in",
          filters: { id: `eq.${me}` },
        }),
        supabase.getOne<{ id: string; mutual_match_opt_in: boolean; is_discoverable: boolean }>("profiles", {
          select: "id,mutual_match_opt_in,is_discoverable",
          filters: { id: `eq.${otherId}` },
        }),
      ]);
      if (!callerProfile) {
        res.status(409).json({
          error: "Complete your profile before confirming mutual help",
          code: "PROFILE_REQUIRED",
        });
        return;
      }
      if (callerProfile.mutual_match_opt_in !== true) {
        res.status(403).json({ error: "Enable mutual matching in Privacy settings first", code: "MATCHING_CONSENT_REQUIRED" });
        return;
      }
      if (!otherProfile || otherProfile.mutual_match_opt_in !== true || otherProfile.is_discoverable !== true) {
        res.status(404).json({ error: "Match not found", code: "MATCH_NOT_FOUND" });
        return;
      }

      const outcome = await supabase.rpc<unknown>("mutual_handshake_v1", {
        p_caller: me,
        p_other: otherId,
      });
      // Every settled outcome is auditable from the API logs: the confirmed
      // case is exactly where trust_score moved (+0.05 each side, cap 1.0),
      // and blocked attempts are worth seeing too. Pseudonymous UUIDs only.
      req.log?.info?.({ outcome, initiator: me, counterpart: otherId },
        "Mutual-match handshake outcome");
      switch (outcome) {
        case "blocked":
          res.status(403).json({ error: "Handshake unavailable for this account", code: "HANDSHAKE_BLOCKED" });
          return;
        case "not_available":
          res.status(404).json({ error: "Match not found", code: "MATCH_NOT_FOUND" });
          return;
        case "initiated":
        case "already_pending":
          res.json({ status: "initiated", source: "supabase" });
          return;
        case "confirmed":
        case "already_confirmed":
          res.json({ status: outcome, source: "supabase" });
          return;
        default:
          req.log?.error?.({ result: outcome }, "Unexpected mutual-handshake RPC result");
          res.status(502).json({ error: "Handshake could not be recorded" });
          return;
      }
    } catch (error) {
      if (error instanceof SupabaseError) {
        req.log?.error?.({ status: error.status }, "Mutual-match handshake failed");
        res.status(502).json({ error: "Handshake could not be recorded" });
        return;
      }
      throw error;
    }
  },
);

const PreferencesSchema = z.object({
  languages: z.array(z.string().max(8)).max(MAX_LANGUAGES),
  dna: z.record(z.string().max(32), z.string().max(32)),
}).strict();

router.get(
  "/matches/preferences",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    try {
      const row = await supabase.getOne<PreferenceRow>("match_preferences", {
        select: "user_id,languages,dna,dna_version",
        filters: { user_id: `eq.${req.mappedUserId!}` },
      });
      res.json(row ? toPreferences(row) : { languages: [], dna: {} });
    } catch {
      // Includes a database that does not have the table yet.
      res.status(404).json({ error: "Match preferences are not available", code: "FEATURE_UNAVAILABLE" });
    }
  },
);

router.put(
  "/matches/preferences",
  requireMutualMatchRelease,
  requireAuth,
  requireMappedIdentity,
  requireMutualMatchServerFeature,
  async (req, res) => {
    const parsed = PreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid preferences" });
      return;
    }
    const saved: MatchPreferences = {
      languages: cleanLanguages(parsed.data.languages),
      dna: cleanDna(parsed.data.dna),
    };
    try {
      const outcome = await supabase.rpc<string>("set_match_preferences_v1", {
        p_uid: req.mappedUserId!,
        p_languages: saved.languages,
        p_dna: saved.dna,
        p_dna_version: DNA_VERSION,
      });
      if (outcome === "consent_required") {
        res.status(403).json({ error: "Enable mutual matching in Privacy settings first", code: "MATCHING_CONSENT_REQUIRED" });
        return;
      }
      if (outcome !== "saved") throw new Error("Unexpected outcome");
      res.json(saved);
    } catch {
      res.status(503).json({ error: "Preferences could not be saved", code: "PREFERENCES_UNAVAILABLE" });
    }
  },
);

export default router;
