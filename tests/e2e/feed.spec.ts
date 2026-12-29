/**
 * Browser regression coverage for the production-built application.
 *
 * Run: npm run build && npm start, then npm run test:e2e
 * Playwright projects select Chromium, Firefox and WebKit. Mobile checks
 * exercise touch/viewport behavior in each engine.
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

test.describe("Home feed", () => {
  test("loads on desktop without application console errors or failed requests", async ({ page, browserName }) => {
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("requestfailed", (request) => {
      failedRequests.push(`${request.url()} ${request.failure()?.errorText ?? ""}`);
    });

    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-browser");
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await expect(page.getByRole("tab", { name: "For You" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("tab", { name: "Following" })).toBeVisible();
    await expect(page.locator("body")).toContainText(/.+/);
    await expect(page.getByRole("alert").filter({ hasText: /latest posts/i })).toHaveCount(0);

    expect(failedRequests, `no failed requests in ${browserName}`).toEqual([]);
    expect(consoleErrors, `no console errors in ${browserName}`).toEqual([]);
  });

  test("lands directly on the Home Feed in local guest mode without a blocking login gate", async ({ page }) => {
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await expect(page.getByRole("tab", { name: "For You" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("You’re exploring as a Guest on this device.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Create account", exact: true }).first()).toBeVisible();

    await page.getByRole("button", { name: "Dismiss sign-in prompt" }).click();
    await expect(page.getByText("You’re exploring as a Guest on this device.", { exact: true })).toHaveCount(0);
  });

  test("fits a 360px mobile viewport and keeps the feed usable", async ({ browser, browserName }) => {
    for (const deviceName of ["Pixel 7", "iPhone 14"]) {
      const context = await browser.newContext({
        viewport: { width: 360, height: 800 },
        // Firefox does not implement Playwright's mobile device emulation.
        // Keep the narrow viewport and touch input there; Chromium/WebKit
        // additionally exercise mobile viewport semantics.
        ...(browserName === "firefox" ? {} : { isMobile: true }),
        hasTouch: true,
        userAgent: deviceName === "Pixel 7"
          ? "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36"
          : "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      });
      try {
        await context.addInitScript(() => {
          localStorage.setItem("brain-builder-guest", "guest-e2e-mobile");
          localStorage.setItem("brain-drain-onboarded", "1");
        });
        const page = await context.newPage();
        await page.goto(BASE, { waitUntil: "domcontentloaded" });
        await continueAsGuestWhenNeeded(page);
        await expect(page.getByRole("tab", { name: "For You" })).toBeVisible({ timeout: 20_000 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `horizontal overflow on ${deviceName} in ${browserName}`).toBeLessThanOrEqual(1);
      } finally {
        await context.close();
      }
    }
  });
});

test.describe("Create experience", () => {
  test("keeps the working post flow enabled and disables unfinished board creation", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-create");
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await page.getByRole("button", { name: "Create new post" }).click();
    await expect(page.getByRole("heading", { name: "Create Experience" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create Pin" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Create Board" })).toBeDisabled();
  });

  test("shows a device-only post to its owner, hides it after an account switch, and supports owner deletion", async ({ page }) => {
    const content = "Owner-scoped local post regression " + "A7C9";
    await page.addInitScript(() => {
      // Seed only once: addInitScript also runs on reload, and this test
      // deliberately switches to a second guest identity before reloading.
      if (!localStorage.getItem("brain-builder-guest")) {
        localStorage.setItem("brain-builder-guest", "guest-e2e-local-post-a");
      }
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await page.getByRole("button", { name: "Create new post" }).click();
    await expect(page.getByRole("heading", { name: "Create Experience" })).toBeVisible();
    // The first dialog is a creation chooser. Enter the Pin composer before
    // looking for its content field.
    await page.getByRole("button", { name: /Create Pin/ }).click();
    const composer = page.getByPlaceholder("What are you thinking about, learning, working on, or trying to solve?");
    await expect(composer).toBeVisible();
    await composer.fill(`${content} #systems`);

    // Moderation expectation is stated inline — submitting locally does not
    // interrupt with a blocking confirm dialog and closes cleanly on save.
    await expect(
      page.getByRole("dialog").getByText("New posts start private", { exact: false }),
    ).toBeVisible();
    let unexpectedConfirm = false;
    const onDialog = async (dialog: import("@playwright/test").Dialog) => {
      unexpectedConfirm = true;
      await dialog.dismiss();
    };
    page.on("dialog", onDialog);
    await page.getByRole("button", { name: "Post", exact: true }).last().click();

    await expect(page.getByText("Saved on this device only", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    page.off("dialog", onDialog);
    expect(unexpectedConfirm).toBe(false);

    await expect(page.getByText(content, { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Device only", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "#systems", exact: true }).first()).toBeVisible();

    await page.evaluate(() => localStorage.setItem("brain-builder-guest", "guest-e2e-local-post-b"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await expect(page.getByText(content, { exact: false })).toHaveCount(0);
    await expect(page.getByText("Device only", { exact: true })).toHaveCount(0);

    // Switch back to owner A and delete the local post directly from PostCard.
    await page.evaluate(() => localStorage.setItem("brain-builder-guest", "guest-e2e-local-post-a"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);
    await expect(page.getByText(content, { exact: false }).first()).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Post options" }).first().click();
    await page.getByRole("menuitem", { name: "Delete post" }).click();
    await expect(page.getByRole("heading", { name: "Delete this post?" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Delete post" }).click();

    await expect(page.getByText(content, { exact: false })).toHaveCount(0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);
    await expect(page.getByText(content, { exact: false })).toHaveCount(0);
  });
});
