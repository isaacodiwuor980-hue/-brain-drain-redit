/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({
    localBrains: [], isLoading: false, saveBrainData: vi.fn(), saveBrainDataBatch: vi.fn(), deleteBrain: vi.fn(),
    exportData: vi.fn(), getBrainData: vi.fn(), refresh: vi.fn(),
  }),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "guest-test", uid: "guest-test" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/SampleBrainLibrary", () => ({
  SampleBrainLibrary: ({ open }: { open: boolean }) => open ? <div>sample library open</div> : null,
}));
vi.mock("./BrainCard", () => ({ BrainCard: () => null }));
vi.mock("./BrainDrawer", () => ({ BrainDrawer: () => null }));
vi.mock("./WizardModal", () => ({ WizardModal: () => null }));
vi.mock("./ImportModal", () => ({ ImportModal: () => null }));
vi.mock("./RuntimeEngine", () => ({ RuntimeEngine: () => null }));
vi.mock("@/lib/brain-local-export", () => ({ collectLocalBrainExport: vi.fn() }));
vi.mock("@/lib/brain-local-branch-export", () => ({ createLocalBrainBranchExport: vi.fn() }));

import { Dashboard } from "./Dashboard";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, "", "/library");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
  sessionStorage.clear();
});

async function renderDashboard() {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<Dashboard />));
}

describe("guest sample handoff", () => {
  it("opens the sample library from the URL fallback and consumes the parameter", async () => {
    window.history.replaceState({}, "", "/library?sample=1");
    await renderDashboard();
    await vi.waitFor(() => expect(element!.textContent).toContain("sample library open"));
    expect(window.location.search).toBe("");
  });

  it("opens once from the onboarding storage signal", async () => {
    sessionStorage.setItem("brain-drain-open-sample", "1");
    await renderDashboard();
    await vi.waitFor(() => expect(element!.textContent).toContain("sample library open"));
    expect(sessionStorage.getItem("brain-drain-open-sample")).toBeNull();
  });
});
