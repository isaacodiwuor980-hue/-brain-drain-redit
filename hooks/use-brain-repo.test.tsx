/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  getStrict: vi.fn(),
  getAllStrict: vi.fn(),
  putStrict: vi.fn(),
  readLocalBrainBranchSnapshot: vi.fn(),
  forkLocalBrainBranch: vi.fn(),
  deleteLocalBrainBranch: vi.fn(),
  renameLocalBrainBranch: vi.fn(),
  setLocalBrainDefaultBranch: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));

import { useBrainRepo } from "./use-brain-repo";

let latest: ReturnType<typeof useBrainRepo>;
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

function Probe({ brainId, ownerId }: { brainId: string; ownerId: string }) {
  const value = useBrainRepo(brainId, ownerId);
  useEffect(() => {
    latest = value;
  }, [value]);
  return null;
}

async function mount(brainId = "cloud-brain", ownerId = "owner-1") {
  await act(async () => {
    root.render(<Probe brainId={brainId} ownerId={ownerId} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mock.getStrict.mockReset();
  mock.getAllStrict.mockReset();
  mock.putStrict.mockReset();
  mock.readLocalBrainBranchSnapshot.mockReset();
  mock.forkLocalBrainBranch.mockReset();
  mock.deleteLocalBrainBranch.mockReset();
  mock.renameLocalBrainBranch.mockReset();
  mock.setLocalBrainDefaultBranch.mockReset();
  mock.getAllStrict.mockResolvedValue([]);
  mock.putStrict.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("local Brain branch registry ownership", () => {
  it("keeps cloud-only Brains readable without creating a local branch registry", async () => {
    mock.getStrict.mockResolvedValue(undefined);

    await mount();

    expect(latest.isLocalBrain).toBe(false);
    expect(latest.loadError).toBeNull();
    expect(latest.branches).toEqual([]);
    expect(latest.activeBranchId).toBe("");
    expect(mock.getAllStrict).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not create a local branch registry for another account's cloud stub", async () => {
    mock.getStrict.mockResolvedValue({
      id: "cloud-brain",
      localOwnerId: "different-owner",
      __cloudMetadataOnly: true,
    });

    await mount();

    expect(latest.isLocalBrain).toBe(false);
    expect(latest.loadError).toBeNull();
    expect(latest.branches).toEqual([]);
    expect(mock.getAllStrict).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });
});
