// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LeaderboardPanel } from "./LeaderboardPanel";

const env = vi.hoisted(() => ({ apiEnabled: true, features: { xpLeaderboard: false } }));
const fetchLeaderboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/api/leaderboard", () => ({ fetchLeaderboard }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: { uid: "me" } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function render() {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><LeaderboardPanel /></QueryClientProvider>);
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { host, done: () => act(async () => root.unmount()) };
}

describe("LeaderboardPanel", () => {
  it("shows no standings while switched off", async () => {
    const view = await render();
    expect(view.host.textContent).toContain("Leaderboard unavailable");
    expect(fetchLeaderboard).not.toHaveBeenCalled();
    await view.done();
  });

  it("shows the server's ranking and marks the viewer", async () => {
    env.features.xpLeaderboard = true;
    fetchLeaderboard.mockResolvedValue([
      { ownerId: "a", score: 40, rank: 1, displayName: "Amina" },
      { ownerId: "me", score: 10, rank: 2 },
    ]);
    const view = await render();
    expect([...view.host.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["#1Amina40 XP", "#2You10 XP"]);
    await view.done();
  });
});
