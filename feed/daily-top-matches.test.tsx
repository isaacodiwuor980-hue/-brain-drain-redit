/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Daily Top Mutual Matches module: strict ship-dark rendering (nothing at
 * all when gates are off or the list is empty — no teaser), match reasons
 * and distance on each card, and the bilateral Confirm Mutual Help control
 * with its four handshake states (initiate / request sent / confirm the
 * other side's request / confirmed).
 */

const m = vi.hoisted(() => ({
  matches: undefined as Record<string, unknown>[] | undefined,
  confirmMutate: vi.fn(),
  confirmPending: false,
  confirmVariables: undefined as string | undefined,
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-matches", () => ({
  useDailyMatches: () => ({ data: m.matches, isLoading: m.matches === undefined }),
  useConfirmMutualHelp: () => ({
    mutate: m.confirmMutate,
    isPending: m.confirmPending,
    variables: m.confirmVariables,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: m.toast }),
}));

import { DailyTopMatches } from "./DailyTopMatches";

const baseMatch = {
  userId: "00000000-0000-4000-8000-00000000000a",
  username: "amina",
  displayName: "Amina W.",
  avatarUrl: null,
  score: 0.87,
  breakdown: { mutualUtility: 0.9, proximity: 0.8, oceanAndStyle: 0.7, chronotype: 0.6, trust: 0.5 },
  isMutual: true,
  matchedTags: ["farming", "business", "design"],
  distanceMeters: 600,
  reasons: ["You both offer farming help", "You both need business advice", "Similar daily rhythm", "Fourth reason stays hidden"],
  handshake: "none",
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DailyTopMatches />);
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => root.unmount());
    container?.remove();
  }
  vi.clearAllMocks();
});

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  m.matches = undefined;
  m.confirmMutate = vi.fn();
  m.confirmPending = false;
  m.confirmVariables = undefined;
});

describe("DailyTopMatches ship-dark rendering", () => {
  it("renders nothing while the daily query is gated off or loading", async () => {
    m.matches = undefined;
    await render();
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the ranked list is empty", async () => {
    m.matches = [];
    await render();
    expect(container.innerHTML).toBe("");
  });
});

describe("DailyTopMatches cards", () => {
  it("shows heading, reasons, tags, score, and distance per match", async () => {
    m.matches = [baseMatch];
    await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Daily Top Mutual Matches Nearby");
    expect(text).toContain("Amina W.");
    expect(text).toContain("@amina");
    expect(text).toContain("87% match");
    expect(text).toContain("600 m away");
    // First three reasons only.
    expect(text).toContain("You both offer farming help");
    expect(text).toContain("Similar daily rhythm");
    expect(text).not.toContain("Fourth reason stays hidden");
    expect(text).toContain("two-way");
    for (const tag of ["farming", "business", "design"]) expect(text).toContain(tag);
    // Match reasons live in a real list for screen readers.
    expect(container.querySelector("ul ul, article ul, section ul")).toBeTruthy();
  });

  it("formats kilometre distances", async () => {
    m.matches = [{ ...baseMatch, distanceMeters: 1200 }];
    await render();
    expect(container.textContent).toContain("1.2 km away");
  });
});

describe("DailyTopMatches handshake states", () => {
  it("offers Confirm Mutual Help for an unmatched row and fires the mutation", async () => {
    m.matches = [{ ...baseMatch, handshake: "none" }];
    await render();
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Confirm Mutual Help"),
    );
    expect(button).toBeTruthy();
    expect(button!.disabled).toBe(false);
    await act(async () => {
      button!.click();
    });
    expect(m.confirmMutate).toHaveBeenCalledWith(baseMatch.userId, expect.any(Object));
  });

  it("confirms the other side's pending request from the same button", async () => {
    m.matches = [{ ...baseMatch, handshake: "pending_theirs" }];
    await render();
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Confirm Mutual Help"),
    );
    expect(button).toBeTruthy();
  });

  it("shows a disabled Request sent control for the caller's own pending request", async () => {
    m.matches = [{ ...baseMatch, handshake: "pending_mine" }];
    await render();
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Request sent"),
    );
    expect(button).toBeTruthy();
    expect(button!.disabled).toBe(true);
    expect(container.textContent).not.toContain("Confirm Mutual Help");
  });

  it("shows the settled confirmed badge instead of any button", async () => {
    m.matches = [{ ...baseMatch, handshake: "confirmed" }];
    await render();
    expect(container.textContent).toContain("Mutual help confirmed");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("routes mutation errors to a destructive toast", async () => {
    m.matches = [{ ...baseMatch, handshake: "none" }];
    await render();
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Confirm Mutual Help"),
    )!;
    await act(async () => {
      button.click();
    });
    expect(m.confirmMutate).toHaveBeenCalledTimes(1);
    const onError = (m.confirmMutate.mock.calls[0][1] as { onError: (error: Error) => void }).onError;
    expect(onError).toBeTypeOf("function");
    onError(new Error("Handshake unavailable for this account"));
    expect(m.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining("Could not"),
        description: "Handshake unavailable for this account",
        variant: "destructive",
      }),
    );
  });
});
