/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brain } from "@/lib/types";

const m = vi.hoisted(() => ({
  user: { id: "owner", uid: "owner" } as null | { id: string; uid: string },
  updateOwnedBrain: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/db", () => ({ idb: { updateOwnedBrain: m.updateOwnedBrain } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));

import { BrainCard } from "@/components/BrainCard";

const brain: Brain = {
  id: "brain-1",
  title: "Owned brain",
  category: "",
  description: "",
  created_at: 1,
  root_node_id: null,
  localOwnerId: "owner",
};
let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "owner", uid: "owner" };
  m.updateOwnedBrain.mockImplementation(async (_id: string, _owner: string, update: (current: Brain) => Brain) => update(brain));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
});

async function renderCard(value: Brain, onUpdated = vi.fn()) {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<BrainCard brain={value} onClick={vi.fn()} onUpdated={onUpdated} />));
  return { element, onUpdated };
}

describe("BrainCard owner-scoped favorite writes", () => {
  it("does not expose a mutation for a foreign Brain", async () => {
    const { element } = await renderCard({ ...brain, localOwnerId: "other" });
    expect(element!.querySelector('button[aria-label="Add to favorites"]')).toBeNull();
    expect(m.updateOwnedBrain).not.toHaveBeenCalled();
  });

  it("uses the owner-checked transaction for an owned Brain", async () => {
    const { element, onUpdated } = await renderCard(brain);
    const favorite = element!.querySelector('button[aria-label="Add to favorites"]');
    expect(favorite).not.toBeNull();
    await act(async () => favorite!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(m.updateOwnedBrain).toHaveBeenCalledWith("brain-1", "owner", expect.any(Function));
    expect(onUpdated).toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Brain favorited" }));
  });
});
