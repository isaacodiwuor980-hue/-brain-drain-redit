/**
 * Mutual matching ships dark: the source gate, env flag, client flag and
 * the mutual_match_v1 DB flag are all closed by default. These specs pin
 * that contract against the production server — the HomeFeed module must
 * render nothing (no teaser, no empty state), and the API must fail closed
 * with 404 FEATURE_DISABLED before any auth or database work.
 *
 * They run in CI where the Playwright browsers are installed (the local
 * sandbox cannot download them); see PROGRESS.md for the e2e note.
 */
import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";

async function continueAsGuestWhenNeeded(page: import("@playwright/test").Page) {
  const skip = page.getByRole("button", { name: /skip intro/i });
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
    const guest = page.getByRole("button", { name: /continue as guest/i });
    if (await guest.isVisible().catch(() => false)) await guest.click();
  }
}

test.describe("Mutual matching ship-dark defaults", () => {
  test("home feed renders no Daily Top Mutual Matches module", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "e2e-browser-guest");
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);
    await expect(page.getByRole("tab", { name: "For You" })).toBeVisible({ timeout: 20_000 });
    // The create-post control renders immediately AFTER the module slot in
    // the feed flow, so its visibility proves the slot was evaluated.
    await expect(page.getByRole("button", { name: /create a new post/i })).toBeVisible();
    await expect(page.getByText("Daily Top Mutual Matches Nearby")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm Mutual Help" })).toHaveCount(0);
    await expect(page.getByText("Request sent")).toHaveCount(0);
  });

  test("daily matches API fails closed with FEATURE_DISABLED and no-store", async ({ request }) => {
    const response = await request.get(`${BASE}/api/matches/daily`);
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "Mutual matching is disabled",
      code: "FEATURE_DISABLED",
    });
  });

  test("handshake API is gated before any auth work", async ({ request }) => {
    const response = await request.post(`${BASE}/api/matches/handshake`, {
      data: { userId: "00000000-0000-4000-8000-00000000000a" },
    });
    // No Authorization header sent: the shippable-config gate runs first,
    // so a dark deployment answers 404 for everyone, not 401.
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
  });
});
