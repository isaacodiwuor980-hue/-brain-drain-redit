import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./config", () => ({ config: { supabase: { url: "https://example.test", serviceRoleKey: "test-only", isConfigured: true } } }));
import { supabase } from "./supabase";
afterEach(() => { vi.unstubAllGlobals(); });
describe("owner-conditioned PostgREST update", () => {
  it("sends both id and owner predicates in the same PATCH and requests IDs", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ id: "skill-1" }]), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await supabase.updateMatchingIds("skills", { id: "skill-1", author_id: "alice" }, { title: "Updated" })).toEqual(["skill-1"]);
    const [rawUrl, options] = fetchMock.mock.calls[0]; const url = new URL(rawUrl);
    expect(url.pathname).toBe("/rest/v1/skills"); expect(url.searchParams.get("id")).toBe("eq.skill-1"); expect(url.searchParams.get("author_id")).toBe("eq.alice"); expect(url.searchParams.get("select")).toBe("id");
    expect(options.method).toBe("PATCH"); expect(options.headers.Prefer).toBe("return=representation");
  });
  it("sends an owner-conditioned DELETE and observes missing rows", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await supabase.deleteMatchingIds("skills", { id: "skill-1", author_id: "alice" })).toEqual([]);
    const [rawUrl, options] = fetchMock.mock.calls[0]; const url = new URL(rawUrl);
    expect(url.searchParams.get("id")).toBe("eq.skill-1"); expect(url.searchParams.get("author_id")).toBe("eq.alice");
    expect(options.method).toBe("DELETE"); expect(options.headers.Prefer).toBe("return=representation");
  });
  it("rejects an unexpected success body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "skill-1" }), { status: 200 })));
    await expect(supabase.updateMatchingIds("skills", { id: "skill-1", author_id: "alice" }, {})).rejects.toThrow("Unexpected update response");
  });
  it("refuses unfiltered destructive mutations", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(supabase.update("skills", {}, { title: "nope" })).rejects.toThrow("Refusing unfiltered Supabase UPDATE");
    await expect(supabase.updateMatchingIds("skills", {}, { title: "nope" })).rejects.toThrow("Refusing unfiltered Supabase UPDATE");
    await expect(supabase.deleteMatchingIds("skills", {})).rejects.toThrow("Refusing unfiltered Supabase DELETE");
    await expect(supabase.delete("skills", {})).rejects.toThrow("Refusing unfiltered Supabase DELETE");
    await expect(supabase.deleteNotIn("skills", {}, "id", ["a"])).rejects.toThrow("Refusing unfiltered Supabase DELETE-NOT-IN");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("escapes backslashes before quotes in deleteNotIn", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await supabase.deleteNotIn("skills", { author_id: "alice" }, "slug", ['a\\', 'b"c', 'd\\"e']);
    const [rawUrl] = fetchMock.mock.calls[0];
    const url = new URL(rawUrl);
    expect(url.searchParams.get("slug")).toBe('not.in.("a\\\\","b\\"c","d\\\\\\"e")');
  });
});
