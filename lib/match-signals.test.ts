// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.mock("@/lib/env", () => ({ env: { apiBaseUrl: "" } }));
vi.mock("@/lib/fetch-timeout", () => ({ fetchWithTimeout: (...args: unknown[]) => fetchMock(...args) }));
vi.mock("@/lib/verified-auth-token", () => ({ getVerifiedAuthToken: async () => "token" }));

import { recordActivityHour, shareApproximateLocation } from "./match-signals";

const sent = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body);

describe("matching signals", () => {
  beforeEach(() => {
    localStorage.clear();
    fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  });

  it("counts each UTC hour once, and retries an hour that failed", async () => {
    const at = new Date("2026-12-29T07:15:00Z");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 502 }));
    await recordActivityHour("u1", at);
    await recordActivityHour("u1", at);
    await recordActivityHour("u1", at);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent()).toEqual({ hour: 7 });
  });

  it("sends a rounded position only when asked", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (ok: PositionCallback) => ok({ coords: { latitude: -1.286389, longitude: 36.817223 } } as GeolocationPosition) },
    });
    await shareApproximateLocation("u1");
    expect(sent()).toEqual({ lat: -1.286, lng: 36.817 });
  });

  it("explains a declined permission and sends nothing", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (_ok: PositionCallback, fail: PositionErrorCallback) => fail({ code: 1 } as GeolocationPositionError) },
    });
    await expect(shareApproximateLocation("u1")).rejects.toThrow(/declined/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
