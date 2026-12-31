// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { clearLocalAnalytics, getVisibleAnalyticsEvents, setLocalAnalyticsEnabled, setLocalAnalyticsOwner } from "./local-analytics-control";
import { flushAnalyticsEvents, trackEvent } from "./analytics";
import * as analyticsApi from "./analytics";

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", {status:200, headers:{"content-type":"application/json"}})));
  setLocalAnalyticsOwner("owner-a");
  await setLocalAnalyticsEnabled(true);
});
afterEach(async () => {
  await clearLocalAnalytics().catch(() => undefined);
  setLocalAnalyticsOwner(null);
  resetDBConnection();
  vi.unstubAllGlobals();
});
describe("local activity privacy integration", () => {
  it("does not expose an unscoped activity reader or obsolete query-cache bridge", () => {
    expect("getAnalyticsEvents" in analyticsApi).toBe(false);
    expect("setQueryClientRef" in analyticsApi).toBe(false);
  });
  it("does not collect vote or classification events locally or send them", async () => {
    for (const type of ["post_reaction", "comment_reaction", "comment_classified", "vote_reward"] as const) {
      await trackEvent(type, {postId:"synthetic-post", userId:"synthetic-voter", direction:"upvote"});
    }
    await flushAnalyticsEvents();
    expect(await idb.getAllStrict("analytics_events")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not persist, use, or send newly recorded events when disabled", async () => {
    await setLocalAnalyticsEnabled(false); await trackEvent("topic_selected", {topicId:"example"}); await flushAnalyticsEvents();
    expect(await idb.getAllStrict("analytics_events")).toEqual([]); expect(await getVisibleAnalyticsEvents()).toEqual([]); expect(fetch).not.toHaveBeenCalled();
  });
  it("hides existing signals while disabled and keeps them until explicitly cleared", async () => {
    await trackEvent("topic_selected", {topicId:"example"}); expect(await getVisibleAnalyticsEvents()).toHaveLength(1);
    await setLocalAnalyticsEnabled(false); expect(await getVisibleAnalyticsEvents()).toEqual([]); expect(await idb.getAllStrict("analytics_events")).toHaveLength(1);
    await setLocalAnalyticsEnabled(true); expect(await getVisibleAnalyticsEvents()).toHaveLength(1);
    await clearLocalAnalytics(); expect(await getVisibleAnalyticsEvents()).toEqual([]); await flushAnalyticsEvents(); expect(fetch).not.toHaveBeenCalled();
  });
  it("discards queued activity when another tab clears browser storage", async () => {
    await trackEvent("topic_selected", {topicId:"example"});
    window.dispatchEvent(new StorageEvent("storage", {key:null}));
    await flushAnalyticsEvents(); expect(fetch).not.toHaveBeenCalled();
  });
  it("aborts an in-flight send and does not retry it after turning activity off", async () => {
    let signal: AbortSignal | undefined;
    let notifyStarted!: () => void;
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      notifyStarted();
    }));
    await trackEvent("topic_selected", {topicId:"example"});
    const sending = flushAnalyticsEvents(); await started;
    await setLocalAnalyticsEnabled(false); await sending;
    expect(signal?.aborted).toBe(true);
    await setLocalAnalyticsEnabled(true); await flushAnalyticsEvents();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not send raw search terms, URL queries, or referrer URLs to the backend", async () => {
    await trackEvent("page_view", { search:"?q=private-search", query:"private-query", referrer:"https://example.test/private-referrer", path:"/search?q=private-path", visible:true });
    await flushAnalyticsEvents();
    const body = String(vi.mocked(fetch).mock.calls[0][1]?.body);
    expect(body).not.toContain("private-search"); expect(body).not.toContain("private-query");
    expect(body).not.toContain("private-referrer"); expect(body).not.toContain("private-path");
    const payload = JSON.parse(body).events[0].payload;
    expect(payload.path).toBe("/search"); expect(payload.visible).toBe(true);
  });
  it("allows events again after explicit enable", async () => {
    await setLocalAnalyticsEnabled(false); await setLocalAnalyticsEnabled(true); await trackEvent("topic_selected", {topicId:"example"}); await flushAnalyticsEvents();
    expect(fetch).toHaveBeenCalledTimes(1); expect(await getVisibleAnalyticsEvents()).toHaveLength(1);
  });
  it("drops a queued batch if the preference cannot be checked, rather than replaying later", async () => {
    await trackEvent("topic_selected", {topicId:"example"});
    resetDBConnection(); vi.stubGlobal("indexedDB", undefined);
    await flushAnalyticsEvents(); expect(fetch).not.toHaveBeenCalled();
    vi.stubGlobal("indexedDB", new IDBFactory());
    await flushAnalyticsEvents(); expect(fetch).not.toHaveBeenCalled();
  });
  it("fails closed when browser preference storage is unavailable", async () => {
    resetDBConnection(); vi.stubGlobal("indexedDB", undefined); await trackEvent("topic_selected", {topicId:"example"}); await flushAnalyticsEvents(); expect(fetch).not.toHaveBeenCalled(); await expect(getVisibleAnalyticsEvents()).rejects.toThrow("indexedDB unavailable");
  });
  it("cancels unread analytics response body and attaches an abort signal", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: { cancel } as unknown as ReadableStream<Uint8Array>,
    } as Response);
    await trackEvent("topic_selected", { topicId: "example" });
    await flushAnalyticsEvents();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
