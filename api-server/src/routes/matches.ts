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
  explainMatch,
  normalizeBfi10,
  type MatchInputs,
  type OceanTraits,
} from "../../../lib/mutual-match/score";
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
  "id,username,display_name,avatar_url,offers_tags,needs_tags,h3_res8,h3_res6,comm_vector,hourly_activity,trust_score";

const GeoSchema = z.object({ lat: z.number(), lng: z.number() }).strict();
const ActivitySchema = z.object({ hour: z.number().int().min(0).max(23) }).strict();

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
        supabase.getOne<PersonalityRow>("personality_results", {
          select: "user_id,openness,conscientiousness,extraversion,agreeableness,neuroticism",
          filters: { user_id: `eq.${me}` },
          order: { column: "created_at", ascending: false },
        }),
      ]);

      const ring6 = localRingRes6(caller?.h3_res6 ?? null);
      const ring8 = localRingRes8(caller?.h3_res8 ?? null);

      // The candidate RPC is the fail-closed boundary: it enforces
      // discoverability and bilateral user_blocks exclusion, so any failure
      // here must refuse to serve rather than rank an unverified pool.
      let candidateIds: string[];
      try {
        const ids = await supabase.rpc<unknown>("mutual_match_candidates_v1", {
          p_uid: me,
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

      const [rows, oceanByUser] = await Promise.all([
        supabase.get<SignalRow>("profiles", {
          select: SIGNAL_COLUMNS,
          filters: { id: inFilter(candidateIds), is_discoverable: "eq.true" },
          limit: CANDIDATE_POOL,
        }),
        fetchOceans(candidateIds),
      ]);
      // oceanByUser maps every fetched user to traits or null (neutral);
      // missing key → no personality row → also neutral.

      const myOcean = latestOcean(callerPersonality ?? undefined);
      const myComm = normalizeCommVector(caller?.comm_vector ?? null);
      const myHourly = normalizeHistogram(caller?.hourly_activity ?? null);
      const myOffers = asTagArray(caller?.offers_tags);
      const myNeeds = asTagArray(caller?.needs_tags);
      const myTrust = asTrust(caller?.trust_score ?? 0.5);
      const myH3 = caller?.h3_res8 ?? null;

      const matches = rows.map((row) => {
        const h3GridDistance =
          myH3 && row.h3_res8 ? gridDistanceRes8(myH3, row.h3_res8) : null;
        const inputs: MatchInputs = {
          myOffers,
          myNeeds,
          theirOffers: asTagArray(row.offers_tags),
          theirNeeds: asTagArray(row.needs_tags),
          myOcean,
          theirOcean: oceanByUser.get(row.id) ?? null,
          myCommVector: myComm,
          theirCommVector: normalizeCommVector(row.comm_vector),
          myHourlyActivity: myHourly,
          theirHourlyActivity: normalizeHistogram(row.hourly_activity),
          myH3Res8: myH3,
          theirH3Res8: row.h3_res8 ?? null,
          h3GridDistance,
          myTrust,
          theirTrust: asTrust(row.trust_score),
        };
        const result = computeMatchScore(inputs);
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
          distanceMeters: metres === null ? null : Math.round(metres / 100) * 100,
          reasons: explainMatch(result, displayName),
        };
      });

      // Deterministic order: score desc, then userId asc for exact ties.
      matches.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
      });

      res.json({
        matches: matches.slice(0, limit),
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

/** Latest BFI-10 row per candidate; corrupt latest rows stay null (neutral). */
async function fetchOceans(ids: string[]): Promise<Map<string, OceanTraits | null>> {
  const oceans = new Map<string, OceanTraits | null>();
  const results = await Promise.all(
    chunk(ids, PERSONALITY_CHUNK).map((part) =>
      supabase.get<PersonalityRow>("personality_results", {
        select:
          "user_id,openness,conscientiousness,extraversion,agreeableness,neuroticism",
        filters: { user_id: inFilter(part) },
        order: { column: "created_at", ascending: false },
        limit: 500,
      }),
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
 * POST /matches/activity — bump one chronotype bucket for the caller's
 * local hour (client-supplied but strictly bounded 0..23; the bucket only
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

export default router;
