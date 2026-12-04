import { Router, type IRouter } from "express";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
// A verified Firebase account without an approved Supabase mapping is
// authenticated but not authorized for Supabase-owned resources (403).
router.get("/me", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, requireMappedIdentity, (req, res) => {
  res.json({ uid: req.mappedUserId, mapped: true });
});
export default router;