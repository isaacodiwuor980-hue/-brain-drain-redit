import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { UserProfile } from "@/lib/types";

/**
 * The accordion is the Phase 3 deliverable, so this renders the real component
 * with the Radix wrappers reduced to plain elements: Radix portals render
 * nothing on the server, and the contract under test is our own copy, section
 * set and honesty of the placeholder panels — not Radix's internals.
 */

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

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock("wouter", () => ({ useLocation: () => ["/profile", vi.fn()] }));

const mockCommunities: Array<Record<string, unknown>> = [];
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ communities: mockCommunities }),
}));

import { EditProfileModal } from "./EditProfileModal";

const profile: UserProfile = {
  id: "owner-1",
  username: "isaac",
  displayName: "Isaac Aura",
  bio: "Daily laughs and raw truths.",
  followerCount: 4,
  followingCount: 2,
  personalDetails: {
    phone: "+254101194573",
    location: "Nairobi",
    visibility: { phone: "only_me" },
  },
  family: { relationship: "Single" },
  tags: { pets: ["Dog"] },
};

function render() {
  // renderToStaticMarkup escapes "&" in titles like "Offers & Needs"; decode
  // so section-name assertions read the same copy the user sees.
  const html = renderToStaticMarkup(
    <EditProfileModal
      isOpen
      onClose={() => undefined}
      profile={profile}
      onSave={async () => undefined}
    />,
  );
  return html.replace(/&amp;/g, "&");
}

describe("Edit profile modal", () => {
  it("renders every reference section in one accordion", () => {
    const html = render();
    for (const section of [
      "Intro",
      "Category",
      "Personal details",
      "Contact info",
      "Work",
      "Education",
      "Hobbies",
      "Interests",
      "Offers & Needs",
      "Travel",
      "Communities",
      "Badges",
    ]) {
      expect(html, `missing section ${section}`).toContain(section);
    }
    // Sections are collapsed accordions, not tabs: one expanded panel at a time.
    expect(html).toContain('aria-expanded="true"');
  });

  it("explains the visibility model instead of inventing a friends audience", () => {
    const html = render();
    expect(html).toContain("Only me");
    expect(html).not.toContain("Friends");
  });

  it("does not advertise fields that never persisted", () => {
    const html = render();
    expect(html).not.toContain("Timezone");
    expect(html).not.toContain("Open to Work");
    expect(html).not.toContain("Hire Me");
  });

  it("labels the collapsed panels honestly", () => {
    const html = render();
    // Sections arrive collapsed (accordion), so the summary line is what the
    // user sees before opening them.
    expect(html).toContain("Circles you belong to");
    expect(html).toContain("Earned from missions and contributions");
  });

  it("shows the saved details and a save action", () => {
    const html = render();
    expect(html).toContain("Isaac Aura");
    expect(html).toContain("Daily laughs and raw truths.");
    expect(html).toContain("Save changes");
    expect(html).toContain("Cancel");
  });
});
