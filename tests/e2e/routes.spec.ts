/**
 * Cross-route browser smoke tests for the production-built local-only app.
 * These checks intentionally verify rendered route health, not cloud delivery.
 */
import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const ROUTES = [
  "/missions",
  "/community",
  "/circles/nonexistent-circle",
  "/saved",
  "/messages",
  "/notifications",
  "/profile",
  "/library",
  "/library?workspace=true",
  "/personality-test",
  "/topics",
  "/settings",
  // Discover: the People tab is reachable from the Discover rail's
  // "/search?tab=people" action and the Profile Follow action.
  "/search",
  "/search?tab=people",
  "/route-that-does-not-exist-e2e",
] as const;

test.describe("Production security headers", () => {
  test("keeps the Supabase-only app on a restrictive same-origin policy in local-only mode", async ({ request }) => {
    const response = await request.get(BASE);
    expect(response.ok()).toBeTruthy();

    const csp = response.headers()["content-security-policy"] ?? "";
    expect(csp).toBeTruthy();
    const directives = new Map(
      csp.split(";").map((entry) => {
        const [name, ...values] = entry.trim().split(/\s+/);
        return [name, values] as const;
      }).filter(([name]) => Boolean(name)),
    );

    // The CI E2E server has no Supabase URL configured. It must therefore
    // allow only same-origin requests, scripts and frames; production can
    // add only the exact configured Supabase Auth origin in connect-src.
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("connect-src")).toEqual(["'self'"]);
    expect(directives.get("frame-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'self'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(csp).not.toMatch(/firebaseapp\\.com|identitytoolkit\\.googleapis\\.com|securetoken\\.googleapis\\.com/i);
    expect(csp).not.toContain("https://evil.example");
  });

  test("serves CSP-safe standalone legal documents and external stylesheet", async ({ request }) => {
    const expectedTitles: Record<string, string> = {
      "/privacy-policy": "<title>Privacy Policy — MindSpool</title>",
      "/privacy-policy.html": "<title>Privacy Policy — MindSpool</title>",
      "/terms-of-service": "<title>Terms of Service — MindSpool</title>",
      "/terms-of-service.html": "<title>Terms of Service — MindSpool</title>",
    };
    for (const path of ["/privacy-policy", "/terms-of-service", "/privacy-policy.html", "/terms-of-service.html", "/legal.css"]) {
      const res = await request.get(`${BASE}${path}`);
      expect(res.ok(), `${path} should return HTTP 200`).toBeTruthy();
      const body = await res.text();
      if (path !== "/legal.css") {
        expect(body).toContain(expectedTitles[path]);
        expect(body).not.toContain('<div id="root"></div>');
        expect(body).toContain('href="/legal.css"');
        expect(body).not.toContain("<style>");
      }
    }
  });
});

test.describe("Core application routes", () => {
  test("each core route renders a usable screen without the route error boundary", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-route");
      localStorage.setItem("brain-drain-onboarded", "1");
    });

    for (const route of ROUTES) {
      const pageErrors: string[] = [];
      const onPageError = (error: Error) => pageErrors.push(error.message);
      page.on("pageerror", onPageError);

      await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading").first(), `${route} should render a heading`).toBeVisible({ timeout: 20_000 });
      await expect(page.locator("main#main-content"), `${route} should expose a main landmark`).toBeVisible();
      await expect(page.getByRole("link", { name: "Skip to content" }), `${route} should provide a skip link`).toHaveAttribute("href", "#main-content");
      await expect(page.getByText("This screen hit a snag", { exact: true }), `${route} must not hit the route error boundary`).toHaveCount(0);
      expect(pageErrors, `${route} should not throw uncaught browser errors`).toEqual([]);

      page.off("pageerror", onPageError);
    }
  });
});

test.describe("Profile truthfulness", () => {
  test("does not expose fabricated activity, favorites, or unavailable social actions", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-profile");
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(`${BASE}/profile`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading").first()).toBeVisible({ timeout: 20_000 });

    await expect(page.getByText("Cognitive Architecture Base", { exact: true })).toHaveCount(0);
    await expect(page.getByText("User 1", { exact: true })).toHaveCount(0);
    await expect(page.getByText("User 2", { exact: true })).toHaveCount(0);
    for (const label of ["Set Status", "Share Profile", "Unstar", "Open Brain", "Change profile picture", "Change cover photo"]) {
      await expect(page.getByRole("button", { name: new RegExp(label, "i") })).toHaveCount(0);
    }

    const mentionsTab = page.getByRole("tab", { name: "Mentions" });
    if (await mentionsTab.isVisible().catch(() => false)) {
      await mentionsTab.click();
      await expect(page.getByRole("heading", { name: "Mentions unavailable" })).toBeVisible();
    }
    const favoritesTab = page.getByRole("tab", { name: "Favorites" });
    if (await favoritesTab.isVisible().catch(() => false)) {
      await favoritesTab.click();
      await expect(page.getByRole("heading", { name: "Saved items unavailable" })).toBeVisible();
    }

    const settingsLink = page.getByRole("link", { name: "Open profile settings" });
    if (await settingsLink.isVisible().catch(() => false)) {
      await settingsLink.click();
      await expect(page).toHaveURL(/\/settings(?:\?|$)/);
    }
  });
});

test.describe("Settings diagnostics, accessibility persistence, Saved & Search reactivity", () => {
  test("persists display preferences across reload and keeps developer diagnostics read-only", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-settings");
      localStorage.setItem("brain-drain-onboarded", "1");
    });

    await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
    const reduceMotionSwitch = page.locator("#a11y-reduce-motion");
    await expect(reduceMotionSwitch).toBeVisible({ timeout: 20_000 });
    await reduceMotionSwitch.click();
    await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "on");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "on", { timeout: 20_000 });

    await page.getByRole("button", { name: /developer & diagnostics/i }).click();
    await expect(page.getByText("Local-only offline build", { exact: true })).toBeVisible();
    // Shared posts are switched on, so the summary must say so.
    await expect(page.getByText("Partially enabled", { exact: true })).toBeVisible();
  });

  test("renders Saved tabs truthfully and updates Search input on query changes", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-search-saved");
      localStorage.setItem("brain-drain-onboarded", "1");
    });

    await page.goto(`${BASE}/saved`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("tab", { name: "Saved items" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("tab", { name: "Collections" })).toBeVisible();

    await page.goto(`${BASE}/search?q=alpha`, { waitUntil: "domcontentloaded" });
    const searchInput = page.getByRole("textbox", { name: "Search brains, Circles, people, and posts" });
    await expect(searchInput).toHaveValue("alpha", { timeout: 20_000 });
    await page.goto(`${BASE}/search?q=beta`, { waitUntil: "domcontentloaded" });
    await expect(searchInput).toHaveValue("beta", { timeout: 20_000 });
  });
});
