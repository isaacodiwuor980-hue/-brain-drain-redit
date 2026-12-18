import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  config: {
    supabase: {
      url: "https://example.test",
      serviceRoleKey: "test-only",
      timeoutMs: 321,
      isConfigured: true,
    },
  },
}));

import { supabase } from "./supabase";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Supabase request timeout configuration", () => {
  it("aborts a request at the configured timeout and reports a retryable upstream error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const pending = supabase.get("posts");
    const rejection = expect(pending).rejects.toMatchObject({
      name: "SupabaseError",
      status: 0,
      message: "Supabase request timed out after 321ms",
    });
    await vi.advanceTimersByTimeAsync(321);
    await rejection;
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not convert a caller-initiated abort into a timeout", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const pending = supabase.get("posts", { signal: controller.signal });
    const rejection = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejection;
  });
});
