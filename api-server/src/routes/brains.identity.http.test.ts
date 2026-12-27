import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const db = vi.hoisted(() => ({ getOne: vi.fn(), get: vi.fn(), rpc: vi.fn(), delete: vi.fn(), deleteMatchingIds: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({ supabase: db, SupabaseError: class extends Error { constructor(message: string, public status: number, public body?: unknown) { super(message); } } }));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.headers.authorization?.replace("Bearer ", "");
    if (!subject) { res.status(401).json({ error: "Authentication required" }); return; }
    const authTime = req.headers["x-test-auth-time"] === "missing" ? undefined : req.headers["x-test-auth-time"] ? Number(req.headers["x-test-auth-time"]) : Math.floor(Date.now() / 1000);
    req.auth = { uid: subject === "alice" ? "00000000-0000-4000-8000-000000000001" : subject === "bob" ? "00000000-0000-4000-8000-000000000002" : subject, authTime } as express.Request["auth"]; next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    const subject = req.headers.authorization?.replace("Bearer ", "");
    if (subject) req.auth = { uid: subject === "alice" ? "00000000-0000-4000-8000-000000000001" : subject === "bob" ? "00000000-0000-4000-8000-000000000002" : subject } as express.Request["auth"];
    next();
  },
}));
import router from "./brains";
const a = "00000000-0000-4000-8000-000000000001", b = "00000000-0000-4000-8000-000000000002";
const brain = { id: "brain1", author_id: a, title: "Private", category: "", description: "", root_node_id: null, is_public: false, is_favorite: false, repo_status: null, active_branch: null, created_at: "2025-01-01T00:00:00Z" };
let server: Server, base: string;
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const addr = server.address(); if (!addr || typeof addr === "string") throw new Error("No port"); base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); });
beforeEach(() => {
  vi.clearAllMocks(); db.isConfigured.mockReturnValue(true);
  db.getOne.mockImplementation(async (table: string, _options: { filters: Record<string, string> }) => {
    if (table === "brains") return brain;
    return null;
  });
  db.get.mockResolvedValue([]); db.delete.mockResolvedValue(undefined); db.deleteMatchingIds.mockResolvedValue(["brain1"]);
  db.rpc.mockImplementation(async (name: string, args: {p_uid?: string; p_id?: string}) => {
    if (name === "read_brain_detail_v2") return args.p_uid === a ? { brain, nodes: [] } : null;
    return { created: true, nodeCount: 0, brain };
  });
});
const auth = (user: string) => ({ authorization: `Bearer ${user}` });
async function save(user: string) { return fetch(`${base}/api/brains`, { method: "POST", headers: { ...auth(user), "content-type": "application/json" }, body: JSON.stringify({ brain: { id: "brain1", title: "Private" }, nodes: [] }) }); }
describe("brain routes with mocked identity and database", () => {
  it("pauses full-snapshot save even for mapped accounts", async () => {
    expect((await save("alice")).status).toBe(503);
    expect((await save("not-a-supabase-uuid")).status).toBe(503);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();
  });
  it("scopes private list to the mapped UUID", async () => {
    const response = await fetch(`${base}/api/brains?mine=true`, { headers: auth("alice") });
    expect(response.status).toBe(200);
    expect(db.get).toHaveBeenCalledWith("brains", expect.objectContaining({ filters: { author_id: `eq.${a}` } }));
    expect((await fetch(`${base}/api/brains?mine=true`, { headers: auth("not-a-supabase-uuid") })).status).toBe(403);
  });
  it("does not return mismatched rows from a privileged list query", async () => {
    db.get.mockResolvedValueOnce([brain, {...brain, id:"public", is_public:true}]);
    const guest = await fetch(`${base}/api/brains`);
    expect(guest.status).toBe(502);
    expect(JSON.stringify(await guest.json())).not.toContain("Private");
    db.get.mockResolvedValueOnce([brain, {...brain, id:"other", author_id:b}]);
    const owner = await fetch(`${base}/api/brains?mine=true`, {headers:auth("alice")});
    expect(owner.status).toBe(502);
    expect(JSON.stringify(await owner.json())).not.toContain("Private");
  });
  it("allows owner private read and blocks another user and guest", async () => {
    expect((await fetch(`${base}/api/brains/brain1`, { headers: auth("alice") })).status).toBe(200);
    expect((await fetch(`${base}/api/brains/brain1`, { headers: auth("bob") })).status).toBe(404);
    expect((await fetch(`${base}/api/brains/brain1`)).status).toBe(404);
  });
  it("uses the public-only atomic detail lookup for a guest", async () => {
    const response = await fetch(`${base}/api/brains/brain1`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(db.rpc).toHaveBeenCalledWith("read_brain_detail_v2", {p_id:"brain1",p_uid:null});
    expect(db.get).not.toHaveBeenCalled();
  });
  it("keeps public reads available without authentication", async () => {
    db.rpc.mockResolvedValueOnce({brain:{ ...brain, is_public: true },nodes:[]});
    expect((await fetch(`${base}/api/brains/brain1`)).status).toBe(200);
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenCalledWith("read_brain_detail_v2", {p_id:"brain1",p_uid:null});
  });
  it("rejects malformed or cross-brain detail projections without exposing rows", async () => {
    const malformed = [
      { brain: { ...brain, id: "other-brain" }, nodes: [] },
      { brain, nodes: [{ id: "node1", brain_id: "other-brain", node_type: "outcome" }] },
      { brain: { ...brain, is_public: "true" }, nodes: [] },
    ];
    for (const detail of malformed) {
      db.rpc.mockResolvedValueOnce(detail);
      const response = await fetch(`${base}/api/brains/brain1`, { headers: auth("alice") });
      expect(response.status).toBe(502);
      expect(JSON.stringify(await response.json())).not.toContain("Private");
    }
  });
  it("does not downgrade an invalid authenticated identity to a guest", async () => {
    const response = await fetch(`${base}/api/brains/brain1`, { headers: auth("not-a-supabase-uuid") });
    expect(response.status).toBe(403);
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it("rejects malformed rows from a privileged list query", async () => {
    db.get.mockResolvedValueOnce([{ ...brain, title: undefined }]);
    const response = await fetch(`${base}/api/brains`);
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("Private");
  });

  it("strips inline attachment payloads from public reads except for the owner", async () => {
    const attachments = [{ id: "private-file", data: "data:application/pdf;base64,private-payload" }];
    const detail = {
      brain: { ...brain, is_public: true },
      nodes: [{ id: "node1", brain_id: "brain1", node_type: "question", attachments }],
    };

    db.rpc.mockResolvedValueOnce(detail);
    const guest = await fetch(`${base}/api/brains/brain1`);
    expect(guest.status).toBe(200);
    expect((await guest.json()).nodes[0].attachments).toEqual([]);
    expect(db.rpc).toHaveBeenLastCalledWith("read_brain_detail_v2", { p_id: "brain1", p_uid: null });

    db.rpc.mockResolvedValueOnce(detail);
    const otherUser = await fetch(`${base}/api/brains/brain1`, { headers: auth("bob") });
    expect(otherUser.status).toBe(200);
    expect((await otherUser.json()).nodes[0].attachments).toEqual([]);
    expect(db.rpc).toHaveBeenLastCalledWith("read_brain_detail_v2", { p_id: "brain1", p_uid: b });

    db.rpc.mockResolvedValueOnce(detail);
    const owner = await fetch(`${base}/api/brains/brain1`, { headers: auth("alice") });
    expect(owner.status).toBe(200);
    expect((await owner.json()).nodes[0].attachments).toEqual(attachments);
    expect(db.rpc).toHaveBeenLastCalledWith("read_brain_detail_v2", { p_id: "brain1", p_uid: a });
  });
  it("requires recent sign-in before brain deletion or any database lookup", async () => {
    const remove = (headers: Record<string, string>) => fetch(`${base}/api/brains/brain1`, {method: "DELETE", headers});
    expect((await remove({})).status).toBe(401);
    expect((await remove({...auth("alice"), "x-test-auth-time": "missing"})).status).toBe(403);
    expect((await remove({...auth("alice"), "x-test-auth-time": String(Math.floor(Date.now() / 1000) - 301)})).status).toBe(403);
    expect((await remove({...auth("alice"), "x-test-auth-time": String(Math.floor(Date.now() / 1000) + 60)})).status).toBe(403);
    expect(db.getOne).not.toHaveBeenCalled(); expect(db.delete).not.toHaveBeenCalled(); expect(db.deleteMatchingIds).not.toHaveBeenCalled();
  });
  it("does not report a successful delete when ownership changes before the write", async () => {
    db.deleteMatchingIds.mockResolvedValueOnce([]);
    const response = await fetch(`${base}/api/brains/brain1`, { method: "DELETE", headers: auth("alice") });
    expect(response.status).toBe(404);
    expect(db.deleteMatchingIds).toHaveBeenCalledWith("brains", { id: "brain1", author_id: a });
  });
  it("only deletes for mapped owner and scopes the write", async () => {
    expect((await fetch(`${base}/api/brains/brain1`, { method: "DELETE", headers: auth("bob") })).status).toBe(403);
    expect(db.deleteMatchingIds).not.toHaveBeenCalled();
    expect((await fetch(`${base}/api/brains/brain1`, { method: "DELETE", headers: auth("alice") })).status).toBe(204);
    expect(db.deleteMatchingIds).toHaveBeenCalledWith("brains", { id: "brain1", author_id: a });
  });

  it("rejects oversized brain IDs and malformed read_brain_detail_v2 responses cleanly", async () => {
    const tooLong = "a".repeat(121);
    expect((await fetch(`${base}/api/brains/${tooLong}`)).status).toBe(400);
    expect((await fetch(`${base}/api/brains/${tooLong}`, { method: "DELETE", headers: auth("alice") })).status).toBe(400);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();

    db.rpc.mockResolvedValueOnce({ brain: { ...brain, is_public: true }, nodes: null });
    const malformed = await fetch(`${base}/api/brains/brain1`);
    expect(malformed.status).toBe(502);
  });
});
