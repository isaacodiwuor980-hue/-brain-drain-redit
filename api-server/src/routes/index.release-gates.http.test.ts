import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import apiRouter from "./index";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", apiRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine API test server port");
  }
  baseUrl = "http://127.0.0.1:" + address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

async function get(path: string) {
  const response = await fetch(baseUrl + "/api" + path);
  const body: unknown = await response.json().catch(() => null);
  return { response, body };
}

describe("central API release-gate wiring", () => {
  it("mounts weighted post voting but stops at the source-owned release gate", async () => {
    const { response, body } = await get("/posts/post-1/vote-state-v2");

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      error: "Feature unavailable",
      code: "FEATURE_DISABLED",
    });
  });

  it("keeps binary comment voting behind its independent source-owned interlock", async () => {
    const { response, body } = await get("/comments/comment-1/vote");

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      error: "Binary comment voting is not approved for release",
      code: "COMMENT_VOTING_DISABLED",
    });
  });

  it("keeps shared comments, Stories, and Circles closed before database access", async () => {
    const cases = [
      { path: "/posts/post-1/comments", error: "Shared comments are disabled" },
      { path: "/stories", error: "Shared Stories are disabled" },
      { path: "/communities", error: "Shared Circles are disabled" },
    ];

    for (const testCase of cases) {
      const { response, body } = await get(testCase.path);
      expect(response.status, testCase.path).toBe(404);
      expect(response.headers.get("cache-control"), testCase.path).toBe("no-store");
      expect(body, testCase.path).toMatchObject({
        error: testCase.error,
        code: "FEATURE_DISABLED",
      });
    }
  });
});