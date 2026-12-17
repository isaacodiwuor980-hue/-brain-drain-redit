// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";
import type { UserProfile } from "@/lib/types";

/**
 * Interaction coverage for the accordion: sections open one at a time and the
 * draft validator blocks a save before it reaches `onSave`. Radix portals are
 * replaced with plain elements because happy-dom has no portal layout.
 */

const { toastSpy } = vi.hoisted(() => ({ toastSpy: vi.fn() }));

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
  };
});

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children, ...rest }: { children?: ReactNode }) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/profile", vi.fn()] }));
vi.mock("@/hooks/use-communities", () => ({ useCommunities: () => ({ communities: [] }) }));

import { EditProfileModal } from "./EditProfileModal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profile: UserProfile = {
  id: "owner-1",
  username: "isaac",
  displayName: "Isaac Aura",
  bio: "Daily laughs.",
  followerCount: 0,
  followingCount: 0,
  personalDetails: {},
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  toastSpy.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

function mount(onSave = vi.fn(async () => undefined)) {
  act(() => {
    root.render(
      <EditProfileModal isOpen onClose={() => undefined} profile={profile} onSave={onSave} />,
    );
  });
  return onSave;
}

function toggleButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!button) throw new Error(`No section button containing ${label}`);
  return button as HTMLButtonElement;
}

describe("Edit profile accordion", () => {
  it("opens one section at a time", () => {
    mount();
    expect(container.textContent).not.toContain("You have not earned any badges yet");
    act(() => toggleButton("Badges").click());
    expect(container.textContent).toContain("You have not earned any badges yet");
    expect(container.textContent).not.toContain("Display name");
    act(() => toggleButton("Intro").click());
    expect(container.textContent).toContain("Display name");
  });

  it("refuses to save an empty display name", async () => {
    const onSave = mount();
    const input = container.querySelector("input") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      toggleButton("Save changes").click();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Check these fields" }),
    );
  });

  it("saves through onSave and closes the modal", async () => {
    const onClose = vi.fn();
    const onSave = vi.fn(async () => undefined);
    act(() => {
      root.render(
        <EditProfileModal isOpen onClose={onClose} profile={profile} onSave={onSave} />,
      );
    });
    await act(async () => {
      toggleButton("Save changes").click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Profile updated" }));
    expect(onClose).toHaveBeenCalled();
  });
});
