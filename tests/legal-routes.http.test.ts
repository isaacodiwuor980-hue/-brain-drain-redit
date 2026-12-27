const nativeFetch = globalThis.fetch;
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveLegalPagePath } from "../lib/legal-pages";
import { injectStyleNonces } from "../lib/csp";

let server: Server;
let base: string;
let tempRoot: string;

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mindspool-legal-"));
  fs.mkdirSync(path.join(tempRoot, "public"), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "dist"), { recursive: true });
  fs.copyFileSync(path.resolve("public/privacy-policy.html"), path.join(tempRoot, "public/privacy-policy.html"));
  fs.copyFileSync(path.resolve("public/terms-of-service.html"), path.join(tempRoot, "public/terms-of-service.html"));
  fs.copyFileSync(path.resolve("public/privacy-policy.html"), path.join(tempRoot, "dist/privacy-policy.html"));
  fs.copyFileSync(path.resolve("public/terms-of-service.html"), path.join(tempRoot, "dist/terms-of-service.html"));

  const app = express();
  app.get(["/privacy-policy", "/terms-of-service"], (req, res, next) => {
    const filePath = resolveLegalPagePath(req.path, tempRoot, true);
    if (!filePath) return next();
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.type("html").send(injectStyleNonces(fs.readFileSync(filePath, "utf8"), "test-nonce"));
  });
  app.use((_req, res) => {
    res.status(200).type("html").send('<!DOCTYPE html><html><head><title>MindSpool — Social Intelligence Network</title></head><body><div id="root"></div></body></html>');
  });

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No address");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("standalone legal page resolution", () => {
  it("resolves /privacy-policy and /terms-of-service in both dev (public) and prod (dist) modes", () => {
    expect(resolveLegalPagePath("/privacy-policy", tempRoot, false)).toBe(
      path.join(tempRoot, "public/privacy-policy.html"),
    );
    expect(resolveLegalPagePath("/terms-of-service", tempRoot, true)).toBe(
      path.join(tempRoot, "dist/terms-of-service.html"),
    );
    expect(resolveLegalPagePath("/index", tempRoot, true)).toBeNull();
    expect(resolveLegalPagePath("/search", tempRoot, false)).toBeNull();
  });

  it("serves standalone legal documents at clean URLs instead of falling through to the SPA shell", async () => {
    const privacyRes = await nativeFetch(`${base}/privacy-policy`);
    expect(privacyRes.status).toBe(200);
    expect(privacyRes.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
    const privacyBody = await privacyRes.text();
    expect(privacyBody).toContain("<title>Privacy Policy — MindSpool</title>");
    expect(privacyBody).not.toContain('<div id="root"></div>');

    const termsRes = await nativeFetch(`${base}/terms-of-service`);
    expect(termsRes.status).toBe(200);
    const termsBody = await termsRes.text();
    expect(termsBody).toContain("<title>Terms of Service — MindSpool</title>");
    expect(termsBody).not.toContain('<div id="root"></div>');
  });
});
