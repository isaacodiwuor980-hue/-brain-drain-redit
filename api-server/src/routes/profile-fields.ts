/**
 * Per-field profile audience, enforced by the server.
 *
 * The client already stores `profile.visibility`; this route is the read/write
 * path that makes the choice mean something off-device. Honest scope: with no
 * friends graph there are only two enforceable values — `public` and `only_me`.
 *
 * Inert by default: everything sits behind `profile_field_visibility_v1`, so
 * nothing reads or writes the proposed storage until it exists.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

function requireProfileFieldsGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.profileFieldVisibility || !config.features.profileFieldVisibilityEnabled) {
    res.status(404).json({ error: "Profile field visibility is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("profile_field_visibility_v1")(req, res, next);
}

export const PROFILE_FIELDS = [
  "location",
  "birthday",
  "gender",
  "phone",
  "relationship",
  "work",
  "education",
  "hobbies",
  "interests",
  "places",
] as const;

const FieldSchema = z.enum(PROFILE_FIELDS);
const AudienceSchema = z.enum(["public", "only_me"]);
const PatchSchema = z.object({ audience: AudienceSchema }).strict();
const OwnerId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface VisibilityMap {
  owner_id?: string;
  is_owner?: boolean;
  fields?: Record<string, { audience?: string; updated_at?: string }>;
}

interface SetRow {
  field?: string;
  audience?: string;
  updated_at?: string;
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof SupabaseError)) return null;
  const body = error.body;
  if (typeof body !== "string") return null;
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

function unavailable(res: Response) {
  res.status(503).json({
    error: "Profile audience settings are unavailable",
    code: "PROFILE_FIELDS_UNAVAILABLE",
  });
}

router.get(
  "/profiles/:ownerId/fields",
  requireProfileFieldsGate,
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const viewerId = req.auth?.uid;
    if (!viewerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    const ownerId = String(req.params.ownerId ?? "");
    if (!OwnerId.test(ownerId)) {
      res.status(400).json({ error: "Unknown profile", code: "INVALID_OWNER" });
      return;
    }

    try {
      // The viewer is the verified uid, never a query parameter.
      const map = await supabase.rpc<VisibilityMap | null>("list_profile_field_visibility_v1", {
        p_owner: ownerId,
        p_viewer: viewerId,
      });
      if (!map || typeof map.fields !== "object" || map.fields === null) {
        unavailable(res);
        return;
      }

      const fields: Record<string, { audience: string; updatedAt?: string }> = {};
      for (const [field, value] of Object.entries(map.fields)) {
        if (!(PROFILE_FIELDS as readonly string[]).includes(field)) continue;
        const audience = value?.audience;
        if (audience !== "public" && audience !== "only_me") continue;
        fields[field] = {
          audience,
          ...(typeof value.updated_at === "string" ? { updatedAt: value.updated_at } : {}),
        };
      }

      res.json({
        ownerId: typeof map.owner_id === "string" ? map.owner_id : ownerId,
        isOwner: map.is_owner === true,
        // Unset fields are public, which is what the client already assumes.
        defaultAudience: "public",
        fields,
        audiences: ["public", "only_me"],
      });
    } catch {
      unavailable(res);
    }
  },
);

router.patch(
  "/profiles/me/fields/:field",
  requireProfileFieldsGate,
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    const field = FieldSchema.safeParse(req.params.field);
    if (!field.success) {
      res.status(400).json({ error: "Unknown profile field", code: "INVALID_FIELD" });
      return;
    }

    const body = PatchSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        error: "Choose a supported audience: public or only_me",
        code: "INVALID_AUDIENCE",
      });
      return;
    }

    try {
      const saved = await supabase.rpc<SetRow | null>("set_profile_field_visibility_v1", {
        p_owner: ownerId,
        p_field: field.data,
        p_audience: body.data.audience,
      });
      if (!saved || typeof saved.field !== "string") {
        unavailable(res);
        return;
      }
      res.json({
        field: saved.field,
        audience: saved.audience,
        updatedAt: saved.updated_at,
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === "42501") {
        res
          .status(403)
          .json({ error: "This account cannot change profile audience", code: "ACCOUNT_INACTIVE" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Choose a supported audience", code: "INVALID_AUDIENCE" });
        return;
      }
      unavailable(res);
    }
  },
);

export default router;
