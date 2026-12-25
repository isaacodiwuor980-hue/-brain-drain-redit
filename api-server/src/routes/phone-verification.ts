/**
 * Phone verification for Circle participation.
 *
 * Storage only ever receives HMAC digests (proposal 0034); the plaintext number
 * and the code stay in this process for the length of one request. The code is
 * never returned in a response, and when no SMS provider is configured the
 * route says so instead of creating a request nobody can complete.
 *
 * Both endpoints stay behind `phone_verification_v1` so the feature cannot be
 * reached before the storage exists.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";
import {
  codeDigest,
  generateVerificationCode,
  getSmsTransport,
  hashSecret,
  normalizePhone,
  phoneDigest,
  verificationMessage,
} from "../lib/sms";

const router: IRouter = Router();

function requirePhoneVerificationGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.phoneVerification || !config.features.phoneVerificationEnabled) {
    res.status(404).json({ error: "Phone verification is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("phone_verification_v1")(req, res, next);
}

const RequestSchema = z.object({ phone: z.string().min(8).max(32) }).strict();
const ConfirmSchema = z
  .object({ phone: z.string().min(8).max(32), code: z.string().regex(/^\d{6}$/u) })
  .strict();

const CODE_TTL_SECONDS = 600;

interface StartRow {
  request_id?: string;
  expires_at?: string;
}

interface ConfirmRow {
  status?: string;
  attempts_left?: number;
  verified_at?: string;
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

router.post(
  "/phone/verification/request",
  requirePhoneVerificationGate,
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    const parsed = RequestSchema.safeParse(req.body);
    const phone = parsed.success ? normalizePhone(parsed.data.phone) : null;
    if (!phone) {
      res
        .status(400)
        .json({ error: "Enter a phone number in international format", code: "INVALID_PHONE" });
      return;
    }

    const secret = hashSecret();
    if (!secret) {
      res.status(503).json({
        error: "Phone verification is not configured on this server",
        code: "PHONE_VERIFICATION_NOT_CONFIGURED",
      });
      return;
    }

    const transport = getSmsTransport();
    if (!transport) {
      res.status(503).json({
        error: "No SMS provider is configured, so no code can be sent",
        code: "SMS_PROVIDER_NOT_CONFIGURED",
      });
      return;
    }

    const code = generateVerificationCode();
    try {
      const started = await supabase.rpc<StartRow | null>("start_phone_verification_v1", {
        p_owner: ownerId,
        p_phone_hash: phoneDigest(phone, secret),
        p_code_hash: codeDigest(phone, code, secret),
        p_ttl_seconds: CODE_TTL_SECONDS,
      });
      if (!started || typeof started.request_id !== "string") {
        res.status(503).json({
          error: "Phone verification could not be started",
          code: "PHONE_VERIFICATION_UNAVAILABLE",
        });
        return;
      }

      try {
        await transport.send(phone, verificationMessage(code));
      } catch {
        res.status(502).json({
          error: "The verification message could not be delivered; try again",
          code: "SMS_DELIVERY_FAILED",
        });
        return;
      }

      res.status(201).json({
        requestId: started.request_id,
        expiresAt: started.expires_at,
        expiresInSeconds: CODE_TTL_SECONDS,
        delivery: "sms",
      });
    } catch (error) {
      const code2 = errorCode(error);
      if (code2 === "42501") {
        res
          .status(403)
          .json({ error: "This account cannot verify a phone", code: "ACCOUNT_INACTIVE" });
        return;
      }
      if (code2 === "22023") {
        res
          .status(400)
          .json({ error: "Enter a phone number in international format", code: "INVALID_PHONE" });
        return;
      }
      res.status(503).json({
        error: "Phone verification is unavailable",
        code: "PHONE_VERIFICATION_UNAVAILABLE",
      });
    }
  },
);

router.post(
  "/phone/verification/confirm",
  requirePhoneVerificationGate,
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    const parsed = ConfirmSchema.safeParse(req.body);
    const phone = parsed.success ? normalizePhone(parsed.data.phone) : null;
    if (!parsed.success || !phone) {
      res
        .status(400)
        .json({ error: "Enter the six-digit code sent to your phone", code: "INVALID_CODE" });
      return;
    }

    const secret = hashSecret();
    if (!secret) {
      res.status(503).json({
        error: "Phone verification is not configured on this server",
        code: "PHONE_VERIFICATION_NOT_CONFIGURED",
      });
      return;
    }

    try {
      const result = await supabase.rpc<ConfirmRow | null>("confirm_phone_verification_v1", {
        p_owner: ownerId,
        p_phone_hash: phoneDigest(phone, secret),
        p_code_hash: codeDigest(phone, parsed.data.code, secret),
      });

      switch (result?.status) {
        case "verified":
          res.json({ verified: true, verifiedAt: result.verified_at });
          return;
        case "mismatch":
          res.status(400).json({
            error: "That code does not match",
            code: "CODE_MISMATCH",
            attemptsLeft: typeof result.attempts_left === "number" ? result.attempts_left : null,
          });
          return;
        case "locked":
          res.status(429).json({
            error: "Too many wrong codes; request a new one",
            code: "CODE_LOCKED",
            attemptsLeft: 0,
          });
          return;
        case "expired":
          res.status(410).json({
            error: "This code has expired; request a new one",
            code: "CODE_EXPIRED",
          });
          return;
        default:
          res.status(503).json({
            error: "Phone verification is unavailable",
            code: "PHONE_VERIFICATION_UNAVAILABLE",
          });
      }
    } catch (error) {
      const code = errorCode(error);
      if (code === "42501") {
        res
          .status(403)
          .json({ error: "This account cannot verify a phone", code: "ACCOUNT_INACTIVE" });
        return;
      }
      res.status(503).json({
        error: "Phone verification is unavailable",
        code: "PHONE_VERIFICATION_UNAVAILABLE",
      });
    }
  },
);

export default router;
