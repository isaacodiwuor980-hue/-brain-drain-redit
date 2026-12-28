import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("../lib/supabase", () => ({ supabase: { rpc, isConfigured: () => true } }));
vi.mock("../lib/circle-route-helpers", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireSharedCircles: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from "./circle-polls";

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(() => { server.close(); });

describe("Circle polls release gate", () => {
  it("answers feature-off and never reaches the database", async () => {
    const response = await fetch(`${base}/communities/c1/polls`);
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("FEATURE_DISABLED");
    expect(rpc).not.toHaveBeenCalled();
  });
});
