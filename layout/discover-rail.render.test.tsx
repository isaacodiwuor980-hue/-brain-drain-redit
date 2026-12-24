/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  brains: [] as { id: string; title: string; category: string }[],
  navigate: vi.fn(),
}));

vi.mock("@/hooks/use-device-brains", () => ({
  useDeviceBrains: () => ({ brains: mock.brains }),
}));
vi.mock("@/lib/device", () => ({ triggerHaptic: () => {} }));

import { DiscoverRail } from "./DiscoverRail";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DiscoverRail onNavigate={mock.navigate} />);
  });
}

const text = () => container.textContent ?? "";

function clickByText(label: string) {
  const target = Array.from(container.querySelectorAll("button")).find((btn) =>
    (btn.textContent ?? "").includes(label),
  );
  expect(target, `button containing "${label}"`).toBeTruthy();
  target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.brains = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("DiscoverRail", () => {
  it("shows real device brains instead of invented networks and contributors", async () => {
    mock.brains = [
      { id: "b1", title: "Local Brain One", category: "Engineering" },
      { id: "b2", title: "Local Brain Two", category: "Philosophy" },
    ];
    await render();

    expect(text()).toContain("Local Brain One");
    expect(text()).toContain("Local Brain Two");
    expect(text()).toContain("Engineering");
    // The fabricated panels and the people they named are gone.
    expect(text()).not.toContain("Suggested Networks");
    expect(text()).not.toContain("Active Contributors");
    for (const invented of ["Sarah Connor", "John Smith", "Emma Watson", "alice_dev"]) {
      expect(text()).not.toContain(invented);
    }
  });

  it("states the honest empty case when this device has no brains", async () => {
    await render();

    expect(text()).toContain("No brains on this device yet");
    expect(text()).not.toContain("Local Brain One");
  });

  it("navigates to the Library workspace from a brain row and the Library button", async () => {
    mock.brains = [{ id: "b1", title: "Local Brain One", category: "Engineering" }];
    await render();

    await act(async () => clickByText("Local Brain One"));
    expect(mock.navigate).toHaveBeenCalledWith("/library?brainId=b1");

    mock.navigate.mockClear();
    await act(async () => clickByText("Open Library"));
    expect(mock.navigate).toHaveBeenCalledWith("/library?workspace=device");
  });

  it("links to reachable people discovery at /search?tab=people", async () => {
    await render();

    await act(async () => clickByText("Search people"));
    expect(mock.navigate).toHaveBeenCalledWith("/search?tab=people");
  });

  it("navigates to Circles and opens the command palette", async () => {
    await render();

    await act(async () => clickByText("Browse Circles"));
    expect(mock.navigate).toHaveBeenCalledWith("/community");

    const opened = vi.fn();
    window.addEventListener("bd:open-palette", opened);
    await act(async () => clickByText("Quick search"));
    window.removeEventListener("bd:open-palette", opened);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});
