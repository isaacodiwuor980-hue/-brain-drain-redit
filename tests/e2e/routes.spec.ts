/**
 * Cross-route browser smoke tests for the production-built local-only app.
 * These checks intentionally verify rendered route health, not cloud delivery.
 */
import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const ROUTES = [
  "/missions",
  "/community",
  "/messages",
  "/notifications",
  "/profile",
  "/library",
  "/topics",
  "/settings",
] as const;

test.describe("Core application routes", () => {
  test("each core route renders a usable screen without the route error boundary", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "e2e-route-guest");
      localStorage.setItem("brain-drain-onboarded", "1");
    });

    for (const route of ROUTES) {
      const pageErrors: string[] = [];
      const onPageError = (error: Error) => pageErrors.push(error.message);
      page.on("pageerror", onPageError);

      await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading").first(), `${route} should render a heading`).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("This screen hit a snag", { exact: true }), `${route} must not hit the route error boundary`).toHaveCount(0);
      expect(pageErrors, `${route} should not throw uncaught browser errors`).toEqual([]);

      page.off("pageerror", onPageError);
    }
  });
});
