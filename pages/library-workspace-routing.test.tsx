/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  useDatabase: vi.fn(),
  listBrains: vi.fn(),
  getBrain: vi.fn(),
  dashboardActions: [] as (string | null | undefined)[],
}));

vi.mock("@/hooks/use-database", () => ({ useDatabase: m.useDatabase }));
vi.mock("@/components/Dashboard", () => ({
  Dashboard: ({ initialAction }: { initialAction?: string | null }) => {
    m.dashboardActions.push(initialAction);
    return <div data-testid="device-dashboard">device-dashboard:{initialAction ?? "none"}</div>;
  },
}));
vi.mock("@/components/library/PathwaysTab", () => ({
  PathwaysTab: () => <div>pathways-tab</div>,
}));
vi.mock("@/components/library/ShareModal", () => ({
  ShareModal: () => null,
}));
vi.mock("@/lib/api/brains", () => ({
  listBrains: m.listBrains,
  getBrain: m.getBrain,
}));

import { LibraryPage } from "./LibraryPage";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderLibrary(url = "/library") {
  window.history.replaceState({}, "", url);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<LibraryPage />);
  });
}

function clickButton(label: string) {
  const target = Array.from(container.querySelectorAll("button")).find((btn) =>
    (btn.textContent ?? "").includes(label),
  );
  expect(target, `button "${label}"`).toBeTruthy();
  target!.click();
}

beforeEach(() => {
  vi.clearAllMocks();
  m.dashboardActions = [];
  sessionStorage.clear();
  m.useDatabase.mockReturnValue({ brains: [] });
  m.listBrains.mockResolvedValue({ brains: [], hasMore: false, source: "supabase" });
  m.getBrain.mockResolvedValue(null);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  window.history.replaceState({}, "", "/");
  sessionStorage.clear();
});

describe("LibraryPage public vs device workspace routing", () => {
  it("stays on PublicBrainLibrary by default and switches to Device Workspace on explicit click and back", async () => {
    await renderLibrary("/library");
    expect(container.textContent).toContain("Public brain library");
    expect(container.textContent).toContain("My Device Brains");
    expect(container.textContent).not.toContain("device-dashboard");
    expect(m.useDatabase).not.toHaveBeenCalled();

    await act(async () => clickButton("My Device Brains"));
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:none");

    await act(async () => clickButton("Public Brain Library"));
    expect(container.textContent).toContain("Public brain library");
    expect(container.textContent).not.toContain("device-dashboard");
  });

  it("opens Device Workspace with wizard intent when navigated via ?create=brain", async () => {
    await renderLibrary("/library?create=brain");
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:");
  });

  it("opens Device Workspace when bd:open-brain-wizard is dispatched from PublicBrainLibrary", async () => {
    await renderLibrary("/library");
    expect(container.textContent).toContain("Public brain library");

    await act(async () => {
      window.dispatchEvent(new CustomEvent("bd:open-brain-wizard"));
    });
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:wizard");
  });

  it("opens Device Workspace when Sample Brains is clicked", async () => {
    await renderLibrary("/library");
    await act(async () => clickButton("Sample Brains"));
    expect(container.textContent).toContain("device-dashboard:samples");
  });

  it("opens Device Workspace when ?workspace=device is present while keeping signed-out ?brainId on PublicBrainLibrary", async () => {
    await renderLibrary("/library?brainId=public");
    expect(container.textContent).toContain("Public brain library");
    expect(m.useDatabase).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    container.remove();

    await renderLibrary("/library?workspace=device&brainId=brain-42");
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:none");
  });

  it("clears ?public=1 and enters Device Workspace on My Device Brains, Create New Brain, Sample Brains, and wizard event", async () => {
    await renderLibrary("/library?public=1");
    expect(container.textContent).toContain("Public brain library");

    await act(async () => clickButton("My Device Brains"));
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(window.location.search).not.toContain("public=1");

    await act(async () => clickButton("Public Brain Library"));
    await act(async () => clickButton("Create New Brain"));
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:wizard");
    expect(window.location.search).not.toContain("public=1");

    await act(async () => root.unmount());
    container.remove();

    await renderLibrary("/library?public=1");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("bd:open-brain-wizard"));
    });
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:wizard");
    expect(window.location.search).not.toContain("public=1");

    await act(async () => root.unmount());
    container.remove();

    await renderLibrary("/library?public=1");
    await act(async () => clickButton("Sample Brains"));
    expect(container.textContent).toContain("Device Brain Workspace");
    expect(container.textContent).toContain("device-dashboard:samples");
    expect(window.location.search).not.toContain("public=1");
  });
});
