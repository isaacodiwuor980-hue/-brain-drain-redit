import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
const db=vi.hoisted(()=>({getOne:vi.fn(),insert:vi.fn(),update:vi.fn(),isConfigured:vi.fn(()=>true)}));
vi.mock("../lib/supabase",()=>({supabase:db,SupabaseError:class extends Error {status=500;}}));
vi.mock("../middleware/auth",()=>({requireAuth(req:express.Request,res:express.Response,next:express.NextFunction){const uid=req.header("x-synthetic-user");if(!uid){res.status(401).json({error:"Authentication required"});return;}req.auth={uid};next();}}));
import router from "./onboarding";
const a="00000000-0000-4000-8000-000000000001",b="00000000-0000-4000-8000-000000000002";
let server:Server,base:string;
beforeAll(async()=>{const app=express();app.use(express.json());app.use("/api",router);await new Promise<void>(resolve=>{server=app.listen(0,"127.0.0.1",resolve);});const address=server.address();if(!address||typeof address==="string")throw new Error("No port");base=`http://127.0.0.1:${address.port}`;});
afterAll(async()=>{await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));});
beforeEach(()=>{vi.resetAllMocks();db.isConfigured.mockReturnValue(true);db.getOne.mockResolvedValue(null);});
async function request(path:string,user:string,method="GET",body?:unknown){return fetch(`${base}/api/onboarding${path}`,{method,headers:{"x-synthetic-user":user,"content-type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});}
describe("onboarding identity and preservation (mocked auth/database)",()=>{
  it("returns a private default state for a newly authenticated Supabase user",async()=>{const response=await request("",b);expect(response.status).toBe(200);expect((await response.json()).scratch).toEqual({});expect(db.getOne).toHaveBeenCalledWith("onboarding",expect.objectContaining({filters:{user_id:"eq."+b}}));});
  it("uses the authenticated Supabase UUID and rejects a mismatched returned owner",async()=>{db.getOne.mockResolvedValueOnce({user_id:b,scratch:{secret:"synthetic private"}});const response=await request("",a);expect(response.status).toBe(502);expect(response.headers.get("cache-control")).toBe("no-store");expect(JSON.stringify(await response.json())).not.toContain("synthetic private");});
  it("creates only the authenticated user's initial row",async()=>{const response=await request("/start",a,"POST");expect(response.status).toBe(200);expect(db.insert).toHaveBeenCalledWith("onboarding",expect.objectContaining({user_id:a}));});
  it("does not overwrite scratch with a stale unversioned patch",async()=>{const response=await request("/step/interests","alice","PATCH",{scratch:{data:"synthetic"}});expect(response.status).toBe(503);expect(db.update).not.toHaveBeenCalled();expect(db.insert).not.toHaveBeenCalled();});
});
