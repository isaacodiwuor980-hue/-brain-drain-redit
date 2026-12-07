import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const scriptPath = path.resolve(process.cwd(), "scripts/prepare-netlify-site.mjs");
const temporaryDirectories: string[] = [];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "brain-drain-netlify-"));
  temporaryDirectories.push(root);
  const dist = path.join(root, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await writeFile(path.join(dist, "index.html"), "<!doctype html><html></html>");
  await writeFile(path.join(dist, "server.cjs"), "PRIVATE SERVER");
  await writeFile(path.join(dist, "server.cjs.map"), "{}");
  await writeFile(path.join(dist, "assets", "app.js"), "console.log('public app');");
  await writeFile(path.join(dist, "assets", "app.js.map"), "{}");
  await writeFile(path.join(dist, "favicon.svg"), "<svg></svg>");
  return { root, dist, publish: path.join(root, "dist-netlify") };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe("Netlify static publish preparation", () => {
  it("copies browser assets, excludes the Express bundle and source maps, and writes safe routing headers", async () => {
    const paths = await fixture();
    execFileSync(process.execPath, [scriptPath], {
      cwd: paths.root,
      env: {
        ...process.env,
        VITE_LOCAL_ONLY: "false",
        VITE_API_BASE_URL: "https://api.example.test",
        VITE_SUPABASE_URL: "https://fixture-project.supabase.co",
        VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
      },
    });

    await expect(readFile(path.join(paths.publish, "index.html"), "utf8")).resolves.toContain("<html>");
    await expect(readFile(path.join(paths.publish, "assets", "app.js"), "utf8")).resolves.toContain("public app");
    await expect(readFile(path.join(paths.publish, "favicon.svg"), "utf8")).resolves.toContain("<svg>");
    await expect(readFile(path.join(paths.publish, "server.cjs"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(paths.publish, "server.cjs.map"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(paths.publish, "assets", "app.js.map"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const headers = await readFile(path.join(paths.publish, "_headers"), "utf8");
    expect(headers).toContain("https://api.example.test");
    expect(headers).toContain("script-src 'self'");
    expect(headers).toContain("frame-src 'self'");
    expect(headers).toContain("https://fixture-project.supabase.co");
    expect(headers).not.toContain("firebaseapp.com");
    expect(headers).not.toContain("identitytoolkit.googleapis.com");
    expect(headers).toContain("Content-Security-Policy:");
    expect(headers).toContain("Cache-Control: public, max-age=31536000, immutable");
  });

  it("refuses a cloud-enabled build without an external API origin", async () => {
    const paths = await fixture();
    expect(() => execFileSync(process.execPath, [scriptPath], {
      cwd: paths.root,
      env: { ...process.env, VITE_LOCAL_ONLY: "false", VITE_API_BASE_URL: "", VITE_SUPABASE_URL: "https://fixture-project.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture" },
      stdio: "pipe",
    })).toThrow();
  });

  it("rejects cloud builds without Supabase Auth client configuration", async () => {
    const paths = await fixture();
    expect(() => execFileSync(process.execPath, [scriptPath], {
      cwd: paths.root,
      env: {
        ...process.env,
        VITE_LOCAL_ONLY: "false",
        VITE_API_BASE_URL: "https://api.example.test",
        VITE_SUPABASE_URL: "https://fixture-project.supabase.co",
        VITE_SUPABASE_PUBLISHABLE_KEY: "",
      },
      stdio: "pipe",
    })).toThrow();
  });

  it("allows an explicit local-only preview without inventing a backend URL", async () => {
    const paths = await fixture();
    execFileSync(process.execPath, [scriptPath], {
      cwd: paths.root,
      env: { ...process.env, VITE_LOCAL_ONLY: "true", VITE_API_BASE_URL: "" },
    });
    const apiError = await readFile(path.join(paths.publish, "api-not-hosted.json"), "utf8");
    expect(JSON.parse(apiError)).toMatchObject({ code: "API_BACKEND_NOT_HOSTED" });
    const headers = await readFile(path.join(paths.publish, "_headers"), "utf8");
    expect(headers).not.toContain("firebase");
  });
});
