/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  getStrict: vi.fn(),
  toast: vi.fn(),
  onImport: vi.fn(),
  onClose: vi.fn(),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "alice", uid: "alice", displayName: "Alice" } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/db", () => ({ idb: { getStrict: mock.getStrict } }));

import { ImportModal } from "../ImportModal";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  mock.getStrict.mockResolvedValue({
    id: "brain-1",
    title: "Another account secret",
    localOwnerId: "bob",
  });
  mock.onImport.mockResolvedValue(undefined);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("ImportModal cached Brain collisions", () => {
  it("blocks a file when the cached Brain belongs to another account", async () => {
    await act(async () => {
      root.render(<ImportModal isOpen onClose={mock.onClose} onImport={mock.onImport} />);
    });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File([JSON.stringify({
      brains: [{ id: "brain-1", title: "Imported Brain" }],
      nodes: [],
    })], "brain.json", { type: "application/json" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });

    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(mock.getStrict).toHaveBeenCalledWith("brains", "brain-1");
    expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Import Blocked",
      variant: "destructive",
    }));
    expect(document.body.textContent).not.toContain("Found 1 brains");
    expect(mock.onImport).not.toHaveBeenCalled();
  });
});
