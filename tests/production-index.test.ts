import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createProductionIndexHandler } from "../lib/production-index";

const temporaryDirectories: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function startIndexServer(indexHtmlPath: string) {
  const app = express();
  app.use((_req, res, next) => {
    res.locals.cspNonce = "test-nonce";
    next();
  });
  app.get("/", createProductionIndexHandler(indexHtmlPath));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

describe("production index serving", () => {
  it("serves the rebuilt HTML without restarting and preserves style nonces", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "mindspool-production-index-"));
    temporaryDirectories.push(directory);
    const indexHtmlPath = path.join(directory, "index.html");
    await writeFile(indexHtmlPath, "<html><head><style>old</style></head><body>old-build</body></html>");
    const baseUrl = await startIndexServer(indexHtmlPath);

    const firstResponse = await fetch(`${baseUrl}/`);
    const firstHtml = await firstResponse.text();
    expect(firstResponse.status).toBe(200);
    expect(firstHtml).toContain("old-build");
    expect(firstHtml).toContain('<style nonce="test-nonce"');
    expect(firstResponse.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");

    await writeFile(indexHtmlPath, "<html><head><style>new</style></head><body>new-build</body></html>");
    const secondResponse = await fetch(`${baseUrl}/`);
    const secondHtml = await secondResponse.text();
    expect(secondResponse.status).toBe(200);
    expect(secondHtml).toContain("new-build");
    expect(secondHtml).not.toContain("old-build");

    await rm(indexHtmlPath);
    const missingResponse = await fetch(`${baseUrl}/`);
    expect(missingResponse.status).toBe(503);
    expect(await missingResponse.text()).toContain("temporarily unavailable");
  });
});
