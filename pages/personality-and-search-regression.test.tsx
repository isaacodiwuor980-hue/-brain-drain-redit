/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { personalityApi } from "@/lib/api/community";
import { ApiError } from "@/lib/api-client";

const m = vi.hoisted(() => ({
  isGuest: true,
  openSignIn: vi.fn(),
  openSignUp: vi.fn(),
  setLocation: vi.fn(),
  toast: vi.fn(),
  routeSearch: "q=bob&tab=people",
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: m.isGuest ? { id: "guest-1", uid: "guest-1", displayName: "Guest" } : { id: "u1", uid: "u1", displayName: "Alice" },
    isGuest: m.isGuest,
    openSignIn: m.openSignIn,
    openSignUp: m.openSignUp,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: m.toast }),
}));
vi.mock("wouter", () => ({
  useLocation: () => ["/search", m.setLocation],
  useSearch: () => m.routeSearch,
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ communities: [] }),
}));
vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({ brains: [], localBrains: [], deleteBrain: vi.fn(), exportData: vi.fn() }),
}));
vi.mock("@/hooks/use-discover", () => ({
  useUserSearch: () => ({
    data: [{ id: "u2", username: "bob_builder", displayName: "Bob Builder", avatarUrl: null, followerCount: 2 }],
    isLoading: false,
    isError: false,
  }),
  useFollowUser: () => ({
    isFeatureEnabled: false,
    isPending: false,
    mutate: vi.fn(),
  }),
}));

import PersonalityTestPage from "./PersonalityTestPage";
import { SearchPage } from "./SearchPage";

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

function clickButton(label: string) {
  const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  expect(btn, `button "${label}"`).toBeDefined();
  btn!.click();
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  m.isGuest = true;
  m.routeSearch = "q=bob&tab=people";
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
});

describe("PersonalityTestPage guest prompt and SearchPage tab switching", () => {
  it("warns guest users upfront and offers Sign in / Create account CTAs without hitting /api/personality", async () => {
    const getSpy = vi.spyOn(personalityApi, "get").mockResolvedValue(null);
    try {
      await act(async () => {
        root.render(<PersonalityTestPage />);
      });

      expect(getSpy).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Sign in required to save results");

      await act(async () => clickButton("Sign in to start test"));
      expect(m.openSignIn).toHaveBeenCalledTimes(1);

      await act(async () => clickButton("Create account"));
      expect(m.openSignUp).toHaveBeenCalledTimes(1);
    } finally {
      getSpy.mockRestore();
    }
  });

  it("offers inline sign-in recovery when an expired session hits 401 during test submission", async () => {
    m.isGuest = false;
    const getSpy = vi.spyOn(personalityApi, "get").mockResolvedValue(null);
    const submitSpy = vi.spyOn(personalityApi, "submit").mockRejectedValueOnce(new ApiError("Unauthorized", 401));
    try {
      await act(async () => {
        root.render(<PersonalityTestPage />);
      });
      await act(async () => clickButton("Start test"));

      for (let i = 0; i < 10; i++) {
        const agreeBtn = [...container.querySelectorAll("button")].find(
          (b) => b.textContent?.includes("Agree") && !b.textContent?.includes("Strongly"),
        );
        expect(agreeBtn).toBeDefined();
        await act(async () => {
          agreeBtn?.click();
          await new Promise((r) => setTimeout(r, 270));
        });
      }

      await vi.waitFor(() => expect(container.textContent).toContain("Your session ended before saving"));
      await act(async () => clickButton("Sign in"));
      expect(m.openSignIn).toHaveBeenCalledTimes(1);
    } finally {
      getSpy.mockRestore();
      submitSpy.mockRestore();
    }
  });

  it("switches from All back to People via View all even after overriding ?tab=people", async () => {
    m.isGuest = false;
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <SearchPage />
        </QueryClientProvider>,
      );
    });

    const allTab = [...container.querySelectorAll('[role="tab"]')].find((el) =>
      el.textContent?.includes("All"),
    ) as HTMLElement | undefined;
    expect(allTab).toBeDefined();
    await act(async () => {
      allTab?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      allTab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      allTab?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      allTab?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    });
    expect(allTab?.getAttribute("data-state")).toBe("active");

    await act(async () => clickButton("View all"));
    const peopleTab = [...container.querySelectorAll('[role="tab"]')].find((el) =>
      el.textContent?.includes("People"),
    ) as HTMLElement | undefined;
    expect(peopleTab?.getAttribute("data-state")).toBe("active");
  });
});
