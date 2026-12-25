// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CircleEventsPanel } from "./CircleEventsPanel";

const state = vi.hoisted(() => ({
  hook: {
    events: [] as Array<Record<string, unknown>>,
    isLoading: false,
    error: null as Error | null,
    isEnabled: true,
    isCreating: false,
    isUpdating: false,
    isCancelling: false,
    isSettingRsvp: false,
    createEvent: vi.fn().mockResolvedValue({}),
    updateEvent: vi.fn().mockResolvedValue(undefined),
    cancelEvent: vi.fn().mockResolvedValue(undefined),
    setRsvp: vi.fn().mockResolvedValue("going"),
    refetch: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/hooks/use-circle-events", () => ({
  useCircleEvents: () => state.hook,
}));

const futureEvent = {
  id: "60000000-0000-4000-8000-000000000001",
  communityId: "circle-1",
  title: "Research session",
  description: "Bring one question.",
  location: "Online",
  startsAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  endsAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString(),
  status: "scheduled" as const,
  createdBy: "member-1",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  rsvpCounts: { going: 2, interested: 1 },
  viewerRsvp: null,
  viewerCanManage: true,
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function render(sharedCircle: boolean) {
  act(() => root.render(<CircleEventsPanel communityId="circle-1" sharedCircle={sharedCircle} />));
}

function text(): string {
  return document.body.textContent ?? "";
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll("button")).find((item) =>
    item.textContent?.trim() === label,
  );
  if (!match) throw new Error("Button not found: " + label);
  return match;
}

function change(id: string, value: string) {
  const element = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  if (!element) throw new Error("Input not found: " + id);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.hook.events = [];
  state.hook.isLoading = false;
  state.hook.error = null;
  state.hook.isEnabled = true;
  state.hook.isCreating = false;
  state.hook.isUpdating = false;
  state.hook.isCancelling = false;
  state.hook.isSettingRsvp = false;
  if (root) act(() => root.unmount());
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

describe("CircleEventsPanel", () => {
  it("does not pretend device-only Circles have shared event data", () => {
    render(false);
    expect(text()).toContain("Events are available only in shared Circles so every member sees the same schedule and RSVPs.");
    expect(document.getElementById("circle-event-title")).toBeNull();
  });

  it("keeps event creation hidden while the shared feature gate is closed", () => {
    state.hook.isEnabled = false;
    render(true);
    expect(text()).toContain("Circle Events are not enabled yet");
    expect(document.getElementById("circle-event-title")).toBeNull();
  });

  it("creates an event from validated local date-time inputs", async () => {
    render(true);
    change("circle-event-title", "Research session");
    change("circle-event-description", "Bring one question.");
    change("circle-event-location", "Online");
    change("circle-event-start", "2027-01-01T10:00");
    change("circle-event-end", "2027-01-01T11:00");

    await act(async () => {
      button("Create event").click();
      await Promise.resolve();
    });

    expect(state.hook.createEvent).toHaveBeenCalledWith({
      title: "Research session",
      description: "Bring one question.",
      location: "Online",
      startsAt: new Date("2027-01-01T10:00").toISOString(),
      endsAt: new Date("2027-01-01T11:00").toISOString(),
    });
  });

  it("shows RSVP counts and sends member RSVP and creator cancellation actions", async () => {
    state.hook.events = [futureEvent];
    render(true);
    expect(text()).toContain("2 going");
    expect(text()).toContain("1 interested");

    await act(async () => {
      button("I'm going").click();
      await Promise.resolve();
    });
    expect(state.hook.setRsvp).toHaveBeenCalledWith({
      eventId: futureEvent.id,
      status: "going",
    });

    await act(async () => {
      button("Edit event").click();
      await Promise.resolve();
    });
    change(`circle-event-edit-title-${futureEvent.id}`, "Updated research session");
    change(`circle-event-edit-description-${futureEvent.id}`, "Updated agenda.");
    change(`circle-event-edit-location-${futureEvent.id}`, "Room 2");
    change(`circle-event-edit-start-${futureEvent.id}`, "2027-01-02T10:00");
    change(`circle-event-edit-end-${futureEvent.id}`, "2027-01-02T11:00");
    await act(async () => {
      button("Save changes").click();
      await Promise.resolve();
    });
    expect(state.hook.updateEvent).toHaveBeenCalledWith({
      eventId: futureEvent.id,
      input: {
        title: "Updated research session",
        description: "Updated agenda.",
        location: "Room 2",
        startsAt: new Date("2027-01-02T10:00").toISOString(),
        endsAt: new Date("2027-01-02T11:00").toISOString(),
      },
    });

    await act(async () => {
      button("Cancel event").click();
      await Promise.resolve();
    });
    expect(state.hook.cancelEvent).toHaveBeenCalledWith(futureEvent.id);
  });
});
