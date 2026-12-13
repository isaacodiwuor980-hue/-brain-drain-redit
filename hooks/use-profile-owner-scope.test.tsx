/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: null as null | { uid: string; id: string },
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  updateProfileData: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ idb: { getStrict: mocks.getStrict, putStrict: mocks.putStrict } }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: mocks.user,
    profile: null,
    loading: false,
    updateProfileData: mocks.updateProfileData,
  }),
}));

import { useProfile } from "./use-profile";

let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let client: QueryClient;
let hook!: ReturnType<typeof useProfile>;

function Probe() {
  const value = useProfile();
  useEffect(() => { hook = value; });
  return null;
}

async function mount() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.user = { uid: "alice", id: "alice" };
  mocks.getStrict.mockResolvedValue(undefined);
  mocks.putStrict.mockResolvedValue(undefined);
  mocks.updateProfileData.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  client?.clear();
  element?.remove();
});

describe("account-scoped local appearance settings", () => {
  it("reads only the active account's namespaced settings record", async () => {
    mocks.getStrict.mockImplementation(async (_store: string, id: string) => id === "app-settings:alice" ? ({
      id: "app-settings:alice", localOwnerId: "alice", theme: "dark", notificationsEnabled: false,
    }) : undefined);
    await mount();
    expect(hook.settings).toMatchObject({ localOwnerId: "alice", theme: "dark" });
    expect(mocks.getStrict).toHaveBeenCalledWith("settings", "app-settings:alice");
  });

  it("uses a different record and cache key after switching accounts", async () => {
    mocks.getStrict.mockImplementation(async (_store: string, id: string) => id === "app-settings:bob"
      ? { id, localOwnerId: "bob", theme: "light", notificationsEnabled: true }
      : { id: "app-settings:alice", localOwnerId: "alice", theme: "dark", notificationsEnabled: false });
    await mount();
    expect(hook.settings).toMatchObject({ localOwnerId: "alice", theme: "dark" });
    await act(async () => root.unmount());
    mocks.user = { uid: "bob", id: "bob" };
    await mount();
    expect(hook.settings).toMatchObject({ localOwnerId: "bob", theme: "light" });
    expect(mocks.getStrict).toHaveBeenCalledWith("settings", "app-settings:bob");
  });

  it("does not read any settings record while signed out", async () => {
    mocks.user = null;
    await mount();
    expect(hook.settings).toBeNull();
    expect(mocks.getStrict).not.toHaveBeenCalled();
  });

  it("stamps settings with the active owner and never overwrites a foreign key", async () => {
    await mount();
    await act(async () => {
      await hook.updateSettings({ theme: "dark", notificationsEnabled: false });
    });
    expect(mocks.getStrict).toHaveBeenCalledWith("settings", "app-settings:alice");
    expect(mocks.putStrict).toHaveBeenCalledWith("settings", {
      id: "app-settings:alice",
      localOwnerId: "alice",
      theme: "dark",
      notificationsEnabled: false,
    });
    mocks.getStrict.mockResolvedValueOnce({
      id: "app-settings:alice",
      localOwnerId: "bob",
      theme: "light",
      notificationsEnabled: true,
    });
    await expect(hook.updateSettings({ theme: "light", notificationsEnabled: true }))
      .rejects.toThrow("Settings are not owned by the active account.");
    expect(mocks.putStrict).toHaveBeenCalledTimes(1);
  });

  it("rejects setting writes while signed out", async () => {
    mocks.user = null;
    await mount();
    await expect(hook.updateSettings({ theme: "dark", notificationsEnabled: false }))
      .rejects.toThrow("Sign in or continue as a guest before saving settings.");
    expect(mocks.putStrict).not.toHaveBeenCalled();
  });
});
