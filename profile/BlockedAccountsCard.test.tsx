// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listBlockedAccounts: vi.fn(), unblockAccount: vi.fn() }));
vi.mock("@/lib/api/blocks", () => api);

import { BlockedAccountsCard } from "./BlockedAccountsCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = { userId: "u2", displayName: "Bob", avatarUrl: null, blockedAt: "2026-01-01T00:00:00Z" };
let root: Root;
let host: HTMLDivElement;

async function show() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<BlockedAccountsCard ownerId="u1" />));
}
const unblock = () => act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Unblock Bob"]')!.click());

afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.resetAllMocks(); });

describe("BlockedAccountsCard", () => {
  it("removes an account only after the server confirms the unblock", async () => {
    api.listBlockedAccounts.mockResolvedValue([row]);
    api.unblockAccount.mockRejectedValueOnce(new Error("down")).mockResolvedValue({});
    await show();
    await unblock();
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(host.textContent).toContain("Bob");
    await unblock();
    expect(host.textContent).not.toContain("Bob");
  });

  it("says so when the list cannot be loaded", async () => {
    api.listBlockedAccounts.mockRejectedValue(new Error("down"));
    await show();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded");
    expect(host.textContent).not.toContain("You have not blocked anyone.");
  });
});
