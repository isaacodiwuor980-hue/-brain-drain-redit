// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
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

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function mount(onSave = vi.fn<(next: Partial<UserProfile>) => Promise<void>>(async () => undefined)) {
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
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Check these fields" }));
  });

  it("saves through onSave and closes the modal", async () => {
    const onClose = vi.fn();
    const onSave = vi.fn(async () => undefined);
    act(() => {
      root.render(<EditProfileModal isOpen onClose={onClose} profile={profile} onSave={onSave} />);
    });
    await act(async () => {
      toggleButton("Save changes").click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Profile updated" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("Offers & Needs section", () => {
  function setDraft(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function pressEnter(input: HTMLInputElement) {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  }

  it("adds a custom tag as a normalized chip and saves it through onSave", async () => {
    const onSave = mount();
    act(() => toggleButton("Offers & Needs").click());
    const offersInput = container.querySelector(
      "#edit-profile-offers",
    ) as HTMLInputElement;
    expect(offersInput).toBeTruthy();

    act(() => {
      setDraft(offersInput, "Math Tutoring");
      pressEnter(offersInput);
    });
    // The chip shows exactly the normalized form the matcher will compare.
    expect(container.textContent).toContain("math_tutoring");
    expect(offersInput.value).toBe("");

    await act(async () => {
      toggleButton("Save changes").click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as UserProfile;
    expect(saved.offersTags).toEqual(["math_tutoring"]);
    // Untouched lists are absent (not empty arrays), so the PATCH only
    // carries fields the user actually changed.
    expect(saved.needsTags).toBeUndefined();
    expect(saved.accessibilityTags).toBeUndefined();
  });

  it("picks a curated suggestion and refuses duplicates", () => {
    mount();
    act(() => toggleButton("Offers & Needs").click());
    const offersInput = container.querySelector("#edit-profile-offers") as HTMLInputElement;

    // Typing opens the suggestion list (React onFocus needs focusin, which
    // happy-dom does not deliver reliably — the onChange path is the real UX).
    act(() => {
      setDraft(offersInput, "farm");
    });
    const suggestion = Array.from(
      container.querySelectorAll<HTMLButtonElement>('ul[role="listbox"] button'),
    ).find((button) => button.textContent === "farming");
    expect(suggestion, "curated offer suggestion should be listed").toBeTruthy();

    act(() => {
      suggestion!.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
    });
    expect(container.textContent).toContain("farming");

    // Re-adding the same tag (case/spacing variant) must not duplicate the chip.
    act(() => {
      setDraft(offersInput, "  FARMING ");
      pressEnter(offersInput);
    });
    const chips = Array.from(container.querySelectorAll("li")).filter((li) =>
      li.textContent?.includes("farming"),
    );
    expect(chips).toHaveLength(1);
  });

  it("keeps the three tag lists independent", () => {
    mount();
    act(() => toggleButton("Offers & Needs").click());
    const offersInput = container.querySelector("#edit-profile-offers") as HTMLInputElement;
    const needsInput = container.querySelector("#edit-profile-needs") as HTMLInputElement;
    const accessInput = container.querySelector(
      "#edit-profile-accessibility",
    ) as HTMLInputElement;

    act(() => {
      setDraft(offersInput, "web_dev");
      pressEnter(offersInput);
    });
    act(() => {
      setDraft(needsInput, "math_help");
      pressEnter(needsInput);
    });
    act(() => {
      setDraft(accessInput, "local_meetup");
      pressEnter(accessInput);
    });

    expect(container.textContent).toContain("web_dev");
    expect(container.textContent).toContain("math_help");
    expect(container.textContent).toContain("local_meetup");
    expect(container.querySelectorAll('[aria-label="What I can offer / Skills selected"] li')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="What I need / Looking for selected"] li')).toHaveLength(1);
    expect(
      container.querySelectorAll('[aria-label="Accessibility & trust preferences selected"] li'),
    ).toHaveLength(1);
  });
});
