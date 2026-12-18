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

test.describe("Local messaging reliability", () => {
  test("prevents duplicate sends, disables unsupported photo attachments, and isolates conversations by owner", async ({ page }) => {
    await page.addInitScript(() => {
      // addInitScript runs on every navigation, including reloads. Seed the
      // first owner only once so the test can deliberately switch to owner B.
      if (!localStorage.getItem("brain-builder-guest")) {
        localStorage.setItem("brain-builder-guest", "guest-e2e-message-a");
      }
      localStorage.setItem("brain-drain-onboarded", "1");
    });
    await page.goto(`${BASE}/messages`, { waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);

    await page.getByRole("button", { name: "Start local conversation" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByPlaceholder("Conversation label (not delivered to a user)").fill("QA local conversation");
    await dialog.getByRole("button", { name: "Start Conversation" }).click();

    const composer = page.getByPlaceholder("Type a local note...");
    await expect(composer).toBeVisible();
    await expect(page.getByRole("button", { name: "Photo attachments unavailable" })).toBeDisabled();
    const sendButton = page.getByRole("button", { name: "Send message" });
    await composer.fill("local send path works");
    await sendButton.click();
    await expect(page.getByTestId("message-bubble")).toHaveCount(1);

    await composer.fill("idempotent local message");
    await expect(sendButton).toBeEnabled();
    await composer.evaluate((input) => {
      const form = input.closest("form");
      if (!form) throw new Error("Message composer is not inside a form.");
      form.requestSubmit();
      form.requestSubmit();
    });
    await expect(page.getByTestId("message-bubble")).toHaveCount(2);

    await page.evaluate(() => {
      localStorage.setItem("brain-builder-guest", "guest-e2e-message-b");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await continueAsGuestWhenNeeded(page);
    await expect(page.getByText("Conversations are saved on this device only.", { exact: false })).toBeVisible();
    await expect(page.getByText("QA local conversation", { exact: true })).toHaveCount(0);
  });
});
