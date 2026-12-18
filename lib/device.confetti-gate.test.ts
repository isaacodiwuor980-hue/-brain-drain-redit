/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { confettiSuppressed, resetConfettiSuppressionStateForTests } from "./device";

type MutableNavigator = {
  connection?: { saveData?: boolean };
  getBattery?: () => Promise<{ level: number; charging: boolean }>;
};

function nav(): MutableNavigator {
  return navigator as unknown as MutableNavigator;
}

describe("confettiSuppressed", () => {
  afterEach(() => {
    resetConfettiSuppressionStateForTests();
    vi.restoreAllMocks();
    delete nav().connection;
    delete nav().getBattery;
  });

  it("allows effects on a capable device", () => {
    expect(confettiSuppressed()).toBe(false);
  });

  it("suppresses effects when the user prefers reduced motion", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    expect(confettiSuppressed()).toBe(true);
  });

  it("suppresses effects on save-data connections", () => {
    nav().connection = { saveData: true };
    expect(confettiSuppressed()).toBe(true);
  });

  it("suppresses effects once a low battery is reported", async () => {
    nav().getBattery = () => Promise.resolve({ level: 0.1, charging: false });
    // First call kicks the async battery probe; the answer lands later.
    expect(confettiSuppressed()).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(confettiSuppressed()).toBe(true);
  });

  it("does not suppress for a low battery that is charging", async () => {
    nav().getBattery = () => Promise.resolve({ level: 0.1, charging: true });
    expect(confettiSuppressed()).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(confettiSuppressed()).toBe(false);
  });
});
