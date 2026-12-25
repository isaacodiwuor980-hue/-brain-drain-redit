/**
 * AUTHZ-04: Bilateral user block management (/api/me/blocks).
 *
 * Server-authoritative block edges stored in `public.user_blocks` (proposal
 * 0047). Enforces mapped identity, strict UUID validation, no self-blocks,
 * non-disclosure of inbound blocks, and triple release gating (source interlock,
 * environment flag, server_feature_flags.user_blocks_v1).
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const UuidSchema = z.string().uuid();
const CreateBlockSchema = z.object({ userId: UuidSchema }).strict();

interface BlockRpcResult {
  blockerId: string;
  blockedId: string;
  isBlocked: boolean;
  blockedAt: string | null;
}

interface BlockListRow {
  user_id: string;
  username?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  blocked_at: string;
}

function requireUserBlocks(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.userBlocks || !config.features.userBlocksEnabled) {
    res.status(404).json({ error: "User blocking is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("user_blocks_v1")(req, res, next);
}

router.get("/me/blocks", requireUserBlocks, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const blockerId = req.mappedUserId;
  if (!blockerId) {
    res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
    return;
  }

  try {
    const rows = await supabase.rpc<BlockListRow[] | null>("list_user_blocks_v1", {
      p_blocker_id: blockerId,
      p_limit: 100,
    });
    const entries = Array.isArray(rows)
      ? rows
          .filter(
            (row): row is BlockListRow =>
              Boolean(row && typeof row.user_id === "string" && typeof row.blocked_at === "string"),
          )
          .map((row) => ({
            userId: row.user_id,
            username: typeof row.username === "string" ? row.username : undefined,
            displayName: typeof row.display_name === "string" ? row.display_name : undefined,
            avatarUrl: typeof row.avatar_url === "string" ? row.avatar_url : null,
            blockedAt: row.blocked_at,
          }))
      : [];

    res.json({ blocks: entries, source: "supabase" });
  } catch {
    res.status(503).json({ error: "Blocked accounts list is unavailable", code: "BLOCKS_UNAVAILABLE" });
  }
});

router.post("/me/blocks", requireUserBlocks, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = CreateBlockSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid block request", code: "BLOCK_REQUEST_INVALID" });
    return;
  }
  const blockerId = req.mappedUserId!;
  const blockedId = parsed.data.userId.toLowerCase();
  if (blockerId.toLowerCase() === blockedId) {
    res.status(400).json({ error: "You cannot block your own account", code: "CANNOT_BLOCK_SELF" });
    return;
  }

  try {
    const result = await supabase.rpc<BlockRpcResult>("set_user_block_v1", {
      p_blocker_id: blockerId,
      p_blocked_id: blockedId,
      p_blocked: true,
    });
    if (
      !result ||
      result.blockerId?.toLowerCase() !== blockerId.toLowerCase() ||
      result.blockedId?.toLowerCase() !== blockedId ||
      result.isBlocked !== true
    ) {
      res.status(503).json({ error: "Block could not be confirmed", code: "BLOCK_WRITE_UNCONFIRMED" });
      return;
    }
    res.status(200).json({
      userId: result.blockedId,
      isBlocked: true,
      blockedAt: result.blockedAt,
    });
  } catch (error) {
    const code = parseSupabaseErrorBody(error).code;
    if (code === "P0002") {
      res.status(404).json({ error: "Account not found", code: "USER_NOT_FOUND" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Invalid block request", code: "BLOCK_REQUEST_INVALID" });
      return;
    }
    if (code === "42501") {
      res.status(403).json({ error: "Account cannot perform block actions", code: "BLOCK_FORBIDDEN" });
      return;
    }
    res.status(503).json({ error: "Block could not be recorded", code: "BLOCKS_UNAVAILABLE" });
  }
});

router.delete("/me/blocks/:userId", requireUserBlocks, requireAuth, requireMappedIdentity, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsedId = UuidSchema.safeParse(req.params.userId);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid user ID", code: "BLOCK_REQUEST_INVALID" });
    return;
  }
  const blockerId = req.mappedUserId!;
  const blockedId = parsedId.data.toLowerCase();
  if (blockerId.toLowerCase() === blockedId) {
    res.status(400).json({ error: "Invalid user ID", code: "BLOCK_REQUEST_INVALID" });
    return;
  }

  try {
    const result = await supabase.rpc<BlockRpcResult>("set_user_block_v1", {
      p_blocker_id: blockerId,
      p_blocked_id: blockedId,
      p_blocked: false,
    });
    if (
      !result ||
      result.blockerId?.toLowerCase() !== blockerId.toLowerCase() ||
      result.blockedId?.toLowerCase() !== blockedId ||
      result.isBlocked !== false
    ) {
      res.status(503).json({ error: "Unblock could not be confirmed", code: "BLOCK_WRITE_UNCONFIRMED" });
      return;
    }
    res.status(200).json({ userId: result.blockedId, isBlocked: false, blockedAt: null });
  } catch (error) {
    const code = parseSupabaseErrorBody(error).code;
    if (code === "P0002") {
      res.status(404).json({ error: "Account not found", code: "USER_NOT_FOUND" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Invalid unblock request", code: "BLOCK_REQUEST_INVALID" });
      return;
    }
    if (code === "42501") {
      res.status(403).json({ error: "Account cannot perform block actions", code: "BLOCK_FORBIDDEN" });
      return;
    }
    res.status(503).json({ error: "Unblock could not be recorded", code: "BLOCKS_UNAVAILABLE" });
  }
});

export default router;
