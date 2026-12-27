import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareCloudflareAssets } from "../scripts/prepare-cloudflare-assets.mjs";

const tempDirs: string[] = [];

async function makeFakeDist() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mindspool-cf-test-"));
  tempDirs.push(dir);
  await writeFile(path.join(dir, "index.html"), "<!doctype html><html></html>", "utf8");
  await writeFile(path.join(dir, "server.cjs"), "// private", "utf8");
  return dir;
}

const baseEnv = {
  VITE_LOCAL_ONLY: "false",
  VITE_API_BASE_URL: "",
  VITE_SUPABASE_URL: "https://project.supabase.co",
  VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
};

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("prepareCloudflareAssets", () => {
  it("writes a hardened .assetsignore and _headers with validated CSP_FRAME_ANCESTORS", async () => {
    const distDir = await makeFakeDist();
    await prepareCloudflareAssets({
      distDir,
      env: { ...baseEnv, CSP_FRAME_ANCESTORS: "'self', https://admin.example.com" },
    });

    const ignore = await readFile(path.join(distDir, ".assetsignore"), "utf8");
    for (const pattern of ["server.cjs", "server.cjs.map", "*.cjs", "*.map", "*.ts", "*.tsx", ".env*", ".dev.vars*", ".npmrc", "wrangler.*", "*.pem"]) {
      expect(ignore).toContain(pattern);
    }

    const headers = await readFile(path.join(distDir, "_headers"), "utf8");
    expect(headers).toContain("connect-src 'self' https://project.supabase.co");
    expect(headers).toContain("frame-ancestors 'self' https://admin.example.com");
    expect(headers).toContain("Strict-Transport-Security: max-age=31536000; includeSubDomains");
    expect(headers).toContain("Cache-Control: no-cache, no-store, must-revalidate");
    expect(headers).toContain("  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable");
  });

  it("rejects wildcard frame ancestors, local-only mode, external API origins, and invalid Supabase URLs", async () => {
    const distDir = await makeFakeDist();
    await expect(
      prepareCloudflareAssets({ distDir, env: { ...baseEnv, CSP_FRAME_ANCESTORS: "https://*.example.com" } }),
    ).rejects.toThrow(/wildcard/i);
    await expect(
      prepareCloudflareAssets({ distDir, env: { ...baseEnv, VITE_LOCAL_ONLY: "true" } }),
    ).rejects.toThrow(/VITE_LOCAL_ONLY/i);
    await expect(
      prepareCloudflareAssets({ distDir, env: { ...baseEnv, VITE_API_BASE_URL: "https://api.example.com" } }),
    ).rejects.toThrow(/VITE_API_BASE_URL/i);
    await expect(
      prepareCloudflareAssets({ distDir, env: { ...baseEnv, VITE_SUPABASE_URL: "http://project.supabase.co" } }),
    ).rejects.toThrow(/HTTPS origin/i);
    await expect(
      prepareCloudflareAssets({ distDir, env: { ...baseEnv, VITE_SUPABASE_URL: "https://project.supabase.co/rest/v1" } }),
    ).rejects.toThrow(/HTTPS origin/i);
  });

  it("rejects private configuration files, key material, and symlinks inside distDir", async () => {
    const envDist = await makeFakeDist();
    await writeFile(path.join(envDist, ".env.production"), "SECRET=nope", "utf8");
    await expect(prepareCloudflareAssets({ distDir: envDist, env: baseEnv })).rejects.toThrow(/private configuration/i);

    const keyDist = await makeFakeDist();
    await writeFile(path.join(keyDist, "cert.pem"), "KEY", "utf8");
    await expect(prepareCloudflareAssets({ distDir: keyDist, env: baseEnv })).rejects.toThrow(/private configuration/i);

    const symDist = await makeFakeDist();
    await symlink(path.join(symDist, "index.html"), path.join(symDist, "alias.html"));
    await expect(prepareCloudflareAssets({ distDir: symDist, env: baseEnv })).rejects.toThrow(/symbolic link/i);
  });
});
