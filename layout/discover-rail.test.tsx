/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ useDeviceBrains: vi.fn() }));
vi.mock("@/hooks/use-device-brains", () => ({ useDeviceBrains: m.useDeviceBrains }));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));

import { DiscoverRail } from "./DiscoverRail";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  m.useDeviceBrains.mockReturnValue({ brains: [{ id: "brain/1", title: "Owned brain", category: "Test" }] });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
});

describe("DiscoverRail Brain deep links", () => {
  it("preserves and encodes the owned Brain ID", async () => {
    const onNavigate = vi.fn();
    element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
    await act(async () => root!.render(<DiscoverRail onNavigate={onNavigate} />));
    const brainButton = Array.from(element!.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Owned brain"),
    );
    expect(brainButton).toBeDefined();
    await act(async () => brainButton!.click());
    expect(onNavigate).toHaveBeenCalledWith("/library?brainId=brain%2F1");
  });
});
