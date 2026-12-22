// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";

/**
 * The Circle *creation* flow used a free-text tag field while the Circle admin
 * sheet expected two curated tags. That mismatch meant a freshly created Circle
 * could carry tags the editor would silently drop. This pins the creation flow to
 * the same taxonomy and cap.
 */

const { addCommunity, toastSpy } = vi.hoisted(() => ({
  addCommunity: vi.fn(async (community: Record<string, unknown>) => community),
  toastSpy: vi.fn(),
}));

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogTrigger: Pass,
  };
});

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "owner-1" } }),
}));
vi.mock("@/lib/user-data", () => ({
  userIdOr: () => "owner-1",
  displayNameOr: () => "Isaac Aura",
}));
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ addCommunity, isShared: false }),
}));

import { CreateCircleDialog } from "./CreateCircleDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  addCommunity.mockClear();
  toastSpy.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<CreateCircleDialog />);
  });
});

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.trim().includes(text),
  );
  if (!button) throw new Error(`No button containing ${text}`);
  return button as HTMLButtonElement;
}

const tagButtons = () =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));

describe("Create Circle tags", () => {
  it("replaces the free-text tag field with the curated picker", () => {
    expect(container.querySelector('input[placeholder="coding, accountability"]')).toBeNull();
    expect(tagButtons().length).toBeGreaterThan(10);
    expect(container.textContent).toContain("0 of 2 selected");
  });

  it("refuses a third tag and says why", () => {
    act(() => buttonByText("#coding").click());
    act(() => buttonByText("#art").click());
    act(() => buttonByText("#research").click());
    expect(container.textContent).toContain("Remove a tag first");
    expect(
      tagButtons().filter((button) => button.getAttribute("aria-pressed") === "true"),
    ).toHaveLength(2);
  });

  it("creates the Circle with curated tags only", async () => {
    setValue(
      container.querySelector('input[placeholder="e.g. Daily Hackers"]') as HTMLInputElement,
      "Nairobi Devs",
    );
    setValue(
      container.querySelector('textarea[placeholder^="One sentence"]') as HTMLTextAreaElement,
      "Ship small things together.",
    );
    act(() => buttonByText("#coding").click());
    act(() => buttonByText("#research").click());
    await act(async () => {
      buttonByText("Create Circle").click();
    });
    expect(addCommunity).toHaveBeenCalledTimes(1);
    const created = addCommunity.mock.calls[0][0] as Record<string, unknown>;
    expect(created.tags).toEqual(["coding", "research"]);
    expect(created.name).toBe("Nairobi Devs");
    expect(created.role).toBe("steward");
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Circle created" }));
  });

  it("keeps the create action disabled until name and mission are filled", async () => {
    const submit = () => buttonByText("Create Circle");
    expect(submit().disabled).toBe(true);
    await act(async () => {
      submit().click();
    });
    expect(addCommunity).not.toHaveBeenCalled();

    setValue(
      container.querySelector('input[placeholder="e.g. Daily Hackers"]') as HTMLInputElement,
      "No Mission",
    );
    expect(submit().disabled).toBe(true);

    setValue(
      container.querySelector('textarea[placeholder^="One sentence"]') as HTMLTextAreaElement,
      "Have a mission.",
    );
    expect(submit().disabled).toBe(false);
    expect(addCommunity).not.toHaveBeenCalled();
  });
});
