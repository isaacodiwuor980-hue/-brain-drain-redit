import express, { Router, type IRouter } from "express";
import { config } from "../lib/config";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasValidSignature(bytes: Buffer, contentType: string): boolean {
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (contentType === "image/webp") {
    return bytes.length >= 12 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

const parseImage = express.raw({
  type: ["image/jpeg", "image/png", "image/webp"],
  limit: MAX_IMAGE_BYTES,
});

router.post(
  "/me/profile-image/:kind",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  parseImage,
  async (req, res) => {
    const kind = req.params.kind;
    if (kind !== "avatar" && kind !== "cover") {
      res.status(400).json({ error: "Invalid profile image type" });
      return;
    }

    const rawContentType = req.headers["content-type"] || "";
    const contentType = rawContentType.split(";")[0].trim().toLowerCase();
    const body = Buffer.isBuffer(req.body) ? req.body : null;
    if (!ALLOWED_TYPES.has(contentType) || !body || body.length === 0 || body.length > MAX_IMAGE_BYTES) {
      res.status(400).json({ error: "Choose a JPEG, PNG or WebP image no larger than 2 MB" });
      return;
    }
    if (!hasValidSignature(body, contentType)) {
      res.status(400).json({ error: "Image content does not match its declared file type" });
      return;
    }
    if (!config.supabase.isConfigured) {
      res.status(503).json({ error: "Profile image storage is unavailable" });
      return;
    }

    // Derive the storage key exclusively from the authenticated, server-mapped
    // Supabase UUID. The client cannot choose another user's storage folder.
    const objectPath = `${req.mappedUserId}/profile/${kind}`;
    const baseUrl = config.supabase.url.replace(/\/+$/, "");
    const uploadUrl = `${baseUrl}/storage/v1/object/profile-media/${objectPath}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);

    let upstream: globalThis.Response | null = null;
    try {
      upstream = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          apikey: config.supabase.serviceRoleKey,
          Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
          "Content-Type": contentType,
          "Cache-Control": "no-cache",
          "x-upsert": "true",
        },
        body: new Blob([new Uint8Array(body)], { type: contentType }),
        signal: controller.signal,
      });
      if (!upstream.ok) {
        req.log?.warn?.({ status: upstream.status, kind }, "Profile image upload rejected by storage");
        res.status(502).json({ error: "Profile image upload could not be confirmed" });
        return;
      }

      const url = `${baseUrl}/storage/v1/object/public/profile-media/${objectPath}`;
      res.status(201).json({ url, kind });
    } catch {
      req.log?.warn?.({ kind, aborted: controller.signal.aborted }, "Profile image storage unavailable");
      res.status(502).json({ error: "Profile image upload could not be confirmed" });
    } finally {
      clearTimeout(timeout);
      await upstream?.body?.cancel?.().catch(() => undefined);
    }
  },
);

export default router;
