import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareCloudflareAssets } from "./prepare-cloudflare-assets.mjs";

const directories: string[] = [];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "mindspool-cloudflare-assets-"));
  directories.push(root);
  const distDir = path.join(root, "dist");
  await mkdir(path.join(distDir, "assets"), { recursive: true });
  await writeFile(path.join(distDir, "index.html"), "<!doctype html><html></html>");
  await writeFile(path.join(distDir, "server.cjs"), "PRIVATE SERVER BUNDLE");
  await writeFile(path.join(distDir, "server.cjs.map"), "{}");
  await writeFile(path.join(distDir, "assets", "app.js"), "console.log('public app');");
  return { root, distDir };
}

function validEnv(overrides: Record<string, string> = {}) {
  return {
    ...process.env,
    VITE_LOCAL_ONLY: "false",
    VITE_API_BASE_URL: "",
    VITE_SUPABASE_URL: "https://fixture-project.supabase.co",
    VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe("Cloudflare static asset preparation", () => {
  it("writes restrictive headers and excludes server bundles, source maps and credential filenames", async () => {
    const { distDir } = await fixture();
    await prepareCloudflareAssets({ distDir, env: validEnv() });

    const ignore = await readFile(path.join(distDir, ".assetsignore"), "utf8");
    expect(ignore).toContain("server.cjs");
    expect(ignore).toContain("*.cjs");
    expect(ignore).toContain("*.map");
    expect(ignore).toContain(".env.*");
    expect(ignore).toContain(".dev.vars");
    expect(ignore).toContain("*.key");

    const headers = await readFile(path.join(distDir, "_headers"), "utf8");
    expect(headers).toContain("Content-Security-Policy:");
    expect(headers).toContain("connect-src 'self' https://fixture-project.supabase.co");
    expect(headers).toContain("X-Content-Type-Options: nosniff");
    expect(headers).toContain("Cache-Control: public, max-age=31536000, immutable");
  });

  it("rejects environment and credential files copied into the public directory", async () => {
    const { distDir } = await fixture();
    await writeFile(path.join(distDir, ".env.production"), "SUPABASE_SERVICE_ROLE_KEY=do-not-publish");
    await expect(prepareCloudflareAssets({ distDir, env: validEnv() }))
      .rejects.toThrow(/private configuration or key file/);
  });

  it("rejects symbolic links inside the public directory", async () => {
    const { root, distDir } = await fixture();
    const secret = path.join(root, "private.txt");
    await writeFile(secret, "private");
    await symlink(secret, path.join(distDir, "assets", "private.txt"));
    await expect(prepareCloudflareAssets({ distDir, env: validEnv() }))
      .rejects.toThrow(/symbolic link/);
  });

  it("rejects non-same-origin API configuration and local-only builds", async () => {
    const { distDir } = await fixture();
    await expect(prepareCloudflareAssets({
      distDir,
      env: validEnv({ VITE_API_BASE_URL: "https://api.example.com" }),
    })).rejects.toThrow(/same-origin/);

    await expect(prepareCloudflareAssets({
      distDir,
      env: validEnv({ VITE_LOCAL_ONLY: "true" }),
    })).rejects.toThrow(/VITE_LOCAL_ONLY/);
  });
});
