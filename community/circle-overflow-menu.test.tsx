// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { CircleOverflowMenu } from "./CircleOverflowMenu";
import { readCircleNotificationLevel } from "@/lib/circle-notifications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The Circle menu is the group overflow menu, restricted to what this build can
 * actually do: copy a link, store a device-local notification preference and
 * leave the Circle. The two actions that need server state are labelled.
 */

const baseProps = {
  circleId: "circle-1",
  isMember: true,
  onCopyLink: vi.fn(),
  onLeave: vi.fn(),
};

let container: HTMLDivElement;
let root: Root;

const open = async (props: Partial<Parameters<typeof CircleOverflowMenu>[0]> = {}) => {
  const merged = { ...baseProps, ...props };
  act(() => {
    root.render(<CircleOverflowMenu {...merged} />);
  });
  const trigger = document.querySelector(
    "button[aria-controls='circle-menu-panel']",
  ) as HTMLButtonElement | null;
  if (!trigger) throw new Error("No Circle menu trigger");
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  if (root) act(() => root.unmount());
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

describe("Circle overflow menu", () => {
  it("starts collapsed so the sheet stays readable", () => {
    const html = renderToStaticMarkup(<CircleOverflowMenu {...baseProps} />);
    expect(html).toContain("Circle menu");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Copy link");
  });

  it("lists the actions it can really perform and names the ones it cannot", async () => {
    await open();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Copy link");
    expect(text).toContain("All activity");
    expect(text).toContain("Highlights");
    expect(text).toContain("Muted");
    expect(text).toContain("Leave Circle");
    expect(text).toContain("Manage your content");
    expect(text).toContain("Unfollow or pause");
    // The two unavailable rows must carry a reason, not a dead switch.
    expect(document.querySelectorAll("input[type='checkbox']")).toHaveLength(0);
  });

  it("says the preference is device-local", async () => {
    await open();
    expect(document.body.textContent).toContain("Saved on this device only");
  });

  it("persists a chosen level for this Circle only", async () => {
    const onNotificationChange = vi.fn();
    await open({ onNotificationChange });
    const muted = document.querySelector(
      'input[type="radio"][value="muted"]',
    ) as HTMLInputElement | null;
    if (!muted) throw new Error("No muted option");
    await act(async () => {
      muted.click();
      await Promise.resolve();
    });
    expect(readCircleNotificationLevel("circle-1")).toBe("muted");
    expect(readCircleNotificationLevel("circle-2")).toBe("all");
    expect(onNotificationChange).toHaveBeenCalledWith("muted", true);
  });

  it("hides Leave for a non-member and copies through the caller", async () => {
    const onCopyLink = vi.fn();
    await open({ isMember: false, onCopyLink });
    expect(document.body.textContent).not.toContain("Leave Circle");
    const copy = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Copy link"),
    );
    if (!copy) throw new Error("No copy button");
    await act(async () => {
      copy.click();
      await Promise.resolve();
    });
    expect(onCopyLink).toHaveBeenCalledTimes(1);
  });

  it("follows the Circle it is rendered for when the parent reuses the instance", async () => {
    localStorage.setItem("mindspool:circle-notifications", JSON.stringify({ "circle-2": "muted" }));

    act(() => {
      root.render(<CircleOverflowMenu {...baseProps} circleId="circle-1" />);
    });
    const trigger = document.querySelector("button[aria-controls='circle-menu-panel']");
    if (!trigger) throw new Error("No Circle menu trigger");
    await act(async () => {
      (trigger as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(
      (document.querySelector('input[type="radio"][value="all"]') as HTMLInputElement).checked,
    ).toBe(true);

    // Same instance, different Circle: the stored level must come from circle-2.
    await act(async () => {
      root.render(<CircleOverflowMenu {...baseProps} circleId="circle-2" />);
      await Promise.resolve();
    });
    expect(
      (document.querySelector('input[type="radio"][value="muted"]') as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("reports a refused write instead of pretending it saved", async () => {
    // happy-dom's localStorage is an instance, so the instance method is the
    // one the module actually calls.
    const setItem = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const onNotificationChange = vi.fn();
    await open({ onNotificationChange });
    const highlights = document.querySelector(
      'input[type="radio"][value="highlights"]',
    ) as HTMLInputElement | null;
    if (!highlights) throw new Error("No highlights option");
    await act(async () => {
      highlights.click();
      await Promise.resolve();
    });
    expect(onNotificationChange).toHaveBeenCalledWith("highlights", false);
    setItem.mockRestore();
  });

  it("disables Leave Circle and exposes aria-busy while leaving is in flight", async () => {
    const onLeave = vi.fn();
    await open({ isLeaving: true, onLeave });
    const leaveBtn = Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Leaving"),
    ) as HTMLButtonElement | undefined;
    expect(leaveBtn).toBeDefined();
    expect(leaveBtn?.disabled).toBe(true);
    expect(leaveBtn?.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      leaveBtn?.click();
      await Promise.resolve();
    });
    expect(onLeave).not.toHaveBeenCalled();
  });
});
