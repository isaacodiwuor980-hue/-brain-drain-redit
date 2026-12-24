import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(new URL("../public/sw-killer.js", import.meta.url), "utf8");

function runCleanup(input: {
  href?: string;
  controllerPath?: string | null;
  registrationPaths?: string[];
  registrationScopes?: string[];
}) {
  const replacements: string[] = [];
  const unregistered: string[] = [];
  const cacheDeletes = vi.fn();
  const registrations = (input.registrationPaths ?? []).map((path, index) => ({
    active: { scriptURL: `https://mindspool.example${path}` },
    scope: input.registrationScopes?.[index] ??
      (path === "/sw.js" ? "https://mindspool.example/" : `https://mindspool.example${path.slice(0, path.lastIndexOf("/") + 1)}`),
    unregister: vi.fn(async () => {
      unregistered.push(path);
      return true;
    }),
    id: index,
  }));
  const controller = input.controllerPath
    ? registrations.find((registration) =>
        registration.active.scriptURL === `https://mindspool.example${input.controllerPath}`
      )?.active ?? { scriptURL: `https://mindspool.example${input.controllerPath}` }
    : null;
  const serviceWorker = {
    controller,
    getRegistrations: vi.fn(async () => registrations),
  };
  const window = {
    location: {
      href: input.href ?? "https://mindspool.example/feed?sort=recent#top",
      origin: "https://mindspool.example",
      replace: (value: string) => replacements.push(value),
    },
  };
  const caches = { delete: cacheDeletes, keys: vi.fn(async () => ["other-app-cache"]) };

  runInNewContext(script, { window, navigator: { serviceWorker }, URL, Promise, caches });
  return { replacements, unregistered, cacheDeletes, caches, serviceWorker };
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

describe("legacy service-worker cleanup", () => {
  it("unregisters only the app's known legacy /sw.js worker when it is not controlling this page", async () => {
    const result = runCleanup({
      registrationPaths: ["/sw.js", "/other-app/sw.js"],
    });
    await flushMicrotasks();

    expect(result.unregistered).toEqual(["/sw.js"]);
    expect(result.replacements).toEqual([]);
    expect(result.cacheDeletes).not.toHaveBeenCalled();
    expect(result.caches.keys).not.toHaveBeenCalled();
  });

  it("unregisters a controlling legacy worker before one cache-busting navigation", async () => {
    const result = runCleanup({
      controllerPath: "/sw.js",
      registrationPaths: ["/sw.js"],
    });
    await flushMicrotasks();

    expect(result.unregistered).toEqual(["/sw.js"]);
    expect(result.replacements).toHaveLength(1);
    const refreshed = new URL(result.replacements[0], "https://mindspool.example");
    expect(refreshed.pathname).toBe("/feed");
    expect(refreshed.searchParams.get("sort")).toBe("recent");
    expect(refreshed.searchParams.get("swcleanup")).toBe("2");
    expect(refreshed.hash).toBe("#top");
    expect(result.cacheDeletes).not.toHaveBeenCalled();
  });

  it("does not unregister or reload for a service worker owned by another app", async () => {
    const result = runCleanup({
      controllerPath: "/other-app/sw.js",
      registrationPaths: ["/other-app/sw.js"],
    });
    await flushMicrotasks();

    expect(result.unregistered).toEqual([]);
    expect(result.replacements).toEqual([]);
    expect(result.cacheDeletes).not.toHaveBeenCalled();
  });

  it("does not unregister another app's narrower registration even when it uses /sw.js", async () => {
    const result = runCleanup({
      controllerPath: "/sw.js",
      registrationPaths: ["/sw.js"],
      registrationScopes: ["https://mindspool.example/other-app/"],
    });
    await flushMicrotasks();

    expect(result.unregistered).toEqual([]);
    expect(result.replacements).toEqual([]);
    expect(result.cacheDeletes).not.toHaveBeenCalled();
  });

  it("does not enter a reload loop when the cleanup marker is already present", async () => {
    const result = runCleanup({
      href: "https://mindspool.example/?swcleanup=2",
      controllerPath: "/sw.js",
      registrationPaths: ["/sw.js"],
    });
    await flushMicrotasks();

    expect(result.unregistered).toEqual(["/sw.js"]);
    expect(result.replacements).toEqual([]);
    expect(result.cacheDeletes).not.toHaveBeenCalled();
  });

  it("keeps service-worker teardown out of the React app bootstrap", () => {
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(app).not.toContain("unregisterStaleServiceWorkers");
  });
});
