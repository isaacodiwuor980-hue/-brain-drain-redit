import { afterEach, describe, expect, it, vi } from "vitest";

const previousNodeEnv = process.env.NODE_ENV;
const previousRevocationSetting = process.env.FIREBASE_CHECK_REVOKED;

afterEach(() => {
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  if (previousRevocationSetting === undefined) delete process.env.FIREBASE_CHECK_REVOKED;
  else process.env.FIREBASE_CHECK_REVOKED = previousRevocationSetting;
  vi.resetModules();
});

describe("Firebase token revocation configuration", () => {
  it("defaults to enabled in production", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.FIREBASE_CHECK_REVOKED;
    vi.resetModules();

    const { config } = await import("./config");
    expect(config.firebase.checkRevoked).toBe(true);
  });

  it("does not allow an explicit production override to disable revocation checks", async () => {
    process.env.NODE_ENV = "production";
    process.env.FIREBASE_CHECK_REVOKED = "false";
    vi.resetModules();

    await expect(import("./config")).rejects.toThrow(
      "FIREBASE_CHECK_REVOKED cannot be disabled in production",
    );
  });

  it("allows the explicit development opt-out for isolated local tests", async () => {
    process.env.NODE_ENV = "development";
    process.env.FIREBASE_CHECK_REVOKED = "false";
    vi.resetModules();

    const { config } = await import("./config");
    expect(config.firebase.checkRevoked).toBe(false);
  });
});
