import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const db = vi.hoisted(() => ({ get: vi.fn(), getOne: vi.fn(), insert: vi.fn(), updateMatchingIds: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const uid = req.header("x-synthetic-user");
    if (!uid) { res.status(401).json({error:"Authentication required"}); return; }
    req.auth = {uid: testAuthUid(uid), authTime: Math.floor(Date.now()/1000)}; next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
import router from "./experts";
const a = "00000000-0000-4000-8000-000000000001", b = "00000000-0000-4000-8000-000000000002";
const testAuthUid = (value: string) => value === "alice" ? a : value === "bob" ? b : value;
const id = "12345678-1234-1234-1234-123456789abc";
let server: Server, base: string;
beforeAll(async () => { const app = express(); app.use(express.json()); app.use("/api", router); await new Promise<void>((resolve, reject) => {server=app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));}); const address=server.address(); if(!address || typeof address === "string") throw new Error("No port"); base=`http://127.0.0.1:${address.port}`; });
afterAll(async () => { await new Promise<void>((resolve,reject) => server.close(err => err ? reject(err) : resolve())); });
beforeEach(() => {
  vi.resetAllMocks(); db.isConfigured.mockReturnValue(true); db.insert.mockResolvedValue(undefined); db.updateMatchingIds.mockResolvedValue([id]);
  db.getOne.mockResolvedValue(null);
});
async function request(path:string, user:string, body?:unknown) { return fetch(`${base}/api${path}`, {method:body === undefined ? "GET" : "POST",headers:{"x-synthetic-user":user,"content-type":"application/json"},...(body === undefined ? {} : {body:JSON.stringify(body)})}); }
describe("expert identity boundary with synthetic auth and storage", () => {
  it("creates an application only for the server mapped UUID", async () => {
    const result = await request("/experts", "alice", {displayName:"Example",expertise:"Synthetic",user_id:b});
    expect(result.status).toBe(201);expect(result.headers.get("cache-control")).toBe("no-store");
    const body = await result.json();
    expect(body).toMatchObject({ ok: true, existing: false, id: expect.any(String), status: "draft" });
    expect(db.insert).toHaveBeenCalledWith("experts",expect.objectContaining({ id: body.id, user_id:a,is_public:false }));
  });
  it("rejects malformed legacy identities before private reads or writes", async () => {
    const result = await request("/experts/me", "legacy-firebase-subject");
    expect(result.status).toBe(403);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.updateMatchingIds).not.toHaveBeenCalled();
  });
  it("rejects a mismatched owner returned by the privileged private read", async () => {
    db.getOne.mockResolvedValue({user_id:b,credentials:{secret:"synthetic private"}});
    const result = await request("/experts/me","alice");
    expect(result.status).toBe(502);expect(JSON.stringify(await result.json())).not.toContain("synthetic private");
  });

  it("updates an existing draft instead of creating a second application", async () => {
    const application = { id, credential_status: "draft" };
    db.getOne.mockImplementation(async (table:string, _opts:{filters:Record<string,string>}) => {
      if (table === "experts") return application;
      return null;
    });
    const result = await request("/experts", "alice", {
      displayName: "Updated Name", expertise: "Synthetic Expertise", bio: "Updated biography",
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, existing: true, id, status: "draft" });
    expect(db.updateMatchingIds).toHaveBeenCalledWith("experts", {
      id, user_id: a, credential_status: "draft",
    }, expect.objectContaining({
      display_name: "Updated Name",
      expertise: "Synthetic Expertise",
      bio: "Updated biography",
    }));
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("does not overwrite an application that has already entered review", async () => {
    db.getOne.mockImplementation(async (table:string, _opts:{filters:Record<string,string>}) => {
      if (table === "experts") return { id, credential_status: "pending_review" };
      return null;
    });
    const result = await request("/experts", "alice", {
      displayName: "Changed after submission", expertise: "Other",
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, existing: true, id, status: "pending_review" });
    expect(db.updateMatchingIds).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("resolves a concurrent unique-index conflict to the winning draft", async () => {
    let expertReads = 0;
    db.getOne.mockImplementation(async (table:string, _opts:{filters:Record<string,string>}) => {
      if (table === "experts") {
        expertReads += 1;
        return expertReads === 1 ? null : { id, credential_status: "draft" };
      }
      return null;
    });
    db.insert.mockRejectedValueOnce(new (await import("../lib/supabase")).SupabaseError("duplicate", 409, { code: "23505" }));
    const result = await request("/experts", "alice", {
      displayName: "Example", expertise: "Synthetic",
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, existing: true, id, status: "draft" });
    expect(db.updateMatchingIds).toHaveBeenCalledWith("experts", {
      id, user_id: a, credential_status: "draft",
    }, expect.any(Object));
  });

  it("rejects a different mapped owner before submission", async () => {
    db.getOne.mockResolvedValue({user_id:a,credential_status:"draft"});
    expect((await request(`/experts/${id}/submit`,"bob",{})).status).toBe(403);
    expect(db.updateMatchingIds).not.toHaveBeenCalled();
  });

  it("rejects malformed 36-char non-UUID application IDs", async () => {
    expect((await request("/experts/------------------------------------/submit", "alice", {})).status).toBe(400);
    expect(db.getOne).not.toHaveBeenCalled();
  });

  it("filters upstream rows that do not prove public verified status", async () => {
    const base = {
      id,
      display_name: "Synthetic Expert",
      avatar_url: null,
      bio: "Synthetic biography",
      expertise: "Testing",
      expertise_tags: [],
      reviewed_at: "2026-12-01T00:00:00.000Z",
      created_at: "2026-12-01T00:00:00.000Z",
    };
    db.get.mockResolvedValue([
      { ...base, id: "public-verified", is_public: true, credential_status: "verified" },
      { ...base, id: "private-verified", is_public: false, credential_status: "verified" },
      { ...base, id: "public-pending", is_public: true, credential_status: "pending_review" },
      { ...base, id: "missing-evidence", credential_status: "verified" },
    ]);
    const result = await request("/experts", "alice");
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.experts.map((expert: { id: string }) => expert.id)).toEqual(["public-verified"]);
  });
});
