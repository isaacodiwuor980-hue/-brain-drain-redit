// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateSharedCommunitySettings } from "./communities";

/**
 * The client half of `PATCH /api/communities/:id/settings`. The endpoint is
 * gate-frozen in this build, so the confirmation logic (does the server echo the
 * change we asked for?) is pinned here rather than discovered in production.
 */

const community = {
  id: "circle-1",
  name: "Renamed Circle",
  description: "Fresh description",
  memberCount: 12,
  active: true,
  privacy: "restricted",
  tags: ["coding", "research"],
  joinStatus: "member",
  isJoined: true,
  role: "steward",
};

function respond(body: unknown, status = 200) {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("updateSharedCommunitySettings", () => {
  it("sends only the supplied fields as a PATCH", async () => {
    const fetchMock = respond({
      community: { ...community, tags: ["coding"] },
      source: "supabase",
    });
    const result = await updateSharedCommunitySettings("circle-1", { tags: ["coding"] }, "token-1");
    expect(result.tags).toEqual(["coding"]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/communities/circle-1/settings");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ tags: ["coding"] });
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get("authorization")).toBe("Bearer token-1");
  });

  it("rejects a response that does not confirm the change", async () => {
    respond({ community, source: "supabase" });
    await expect(
      updateSharedCommunitySettings("circle-1", { name: "Different name" }, "token-1"),
    ).rejects.toThrow("Circle name change was not confirmed.");
  });

  it("rejects a privacy or tag mismatch and a different Circle", async () => {
    respond({ community, source: "supabase" });
    await expect(
      updateSharedCommunitySettings("circle-1", { privacy: "public" }, "token-1"),
    ).rejects.toThrow("Circle privacy change was not confirmed.");

    respond({ community, source: "supabase" });
    await expect(
      updateSharedCommunitySettings("circle-1", { tags: ["art"] }, "token-1"),
    ).rejects.toThrow("Circle tags change was not confirmed.");

    respond({ community: { ...community, id: "circle-9" }, source: "supabase" });
    await expect(updateSharedCommunitySettings("circle-1", {}, "token-1")).rejects.toThrow(
      "Circle settings update returned a different Circle.",
    );
  });

  it("rejects an unconfirmed or malformed envelope", async () => {
    respond({ ok: true });
    await expect(updateSharedCommunitySettings("circle-1", {}, "token-1")).rejects.toThrow(
      "Circle settings update was not confirmed.",
    );
  });

  it("surfaces a gate-closed 404 as an API error", async () => {
    respond({ error: "Shared Circles are disabled", code: "FEATURE_DISABLED" }, 404);
    await expect(
      updateSharedCommunitySettings("circle-1", { tags: ["ai"] }, "token-1"),
    ).rejects.toThrow();
  });
});
