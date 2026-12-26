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
    isCancelling: false,
    isSettingRsvp: false,
    createEvent: vi.fn().mockResolvedValue({}),
    cancelEvent: vi.fn().mockResolvedValue(undefined),
    setRsvp: vi.fn().mockResolvedValue("going"),
    refetch: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/hooks/use-circle-events", () => ({
  useCircleEvents: () => state.hook,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function formatLocalDateTime(offsetMs: number): string {
  const date = new Date(Date.now() + offsetMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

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

let container: HTMLDivElement;
let root: Root;

function renderPanel(sharedCircle: boolean) {
  act(() => {
    root.render(<CircleEventsPanel communityId="circle-1" sharedCircle={sharedCircle} />);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.hook.events = [];
  state.hook.isLoading = false;
  state.hook.error = null;
  state.hook.isEnabled = true;
  state.hook.isCreating = false;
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
    renderPanel(false);
    expect(document.body.textContent).toContain(
      "Events are available only in shared Circles so every member sees the same schedule and RSVPs.",
    );
    expect(document.getElementById("circle-event-title")).toBeNull();
  });

  it("keeps event creation hidden while the shared feature gate is closed", () => {
    state.hook.isEnabled = false;
    renderPanel(true);
    expect(document.body.textContent).toContain("Circle Events are not enabled yet");
    expect(document.getElementById("circle-event-title")).toBeNull();
  });

  it("creates an event from validated local date-time inputs", async () => {
    const startInput = formatLocalDateTime(24 * 60 * 60_000);
    const endInput = formatLocalDateTime(25 * 60 * 60_000);
    renderPanel(true);

    act(() => {
      setInputValue(document.getElementById("circle-event-title") as HTMLInputElement, "Research session");
      setInputValue(document.getElementById("circle-event-description") as HTMLTextAreaElement, "Bring one question.");
      setInputValue(document.getElementById("circle-event-location") as HTMLInputElement, "Online");
      setInputValue(document.getElementById("circle-event-start") as HTMLInputElement, startInput);
      setInputValue(document.getElementById("circle-event-end") as HTMLInputElement, endInput);
    });

    const form = document.querySelector("form");
    expect(form).not.toBeNull();
    await act(async () => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(state.hook.createEvent).toHaveBeenCalledWith({
      title: "Research session",
      description: "Bring one question.",
      location: "Online",
      startsAt: new Date(startInput).toISOString(),
      endsAt: new Date(endInput).toISOString(),
    });
  });

  it("shows RSVP counts and sends member RSVP and creator cancellation actions", async () => {
    state.hook.events = [futureEvent];
    renderPanel(true);
    expect(document.body.textContent).toContain("2 going");
    expect(document.body.textContent).toContain("1 interested");

    const rsvpButton = Array.from(document.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("I'm going"),
    );
    expect(rsvpButton).toBeDefined();
    await act(async () => {
      rsvpButton!.click();
    });
    expect(state.hook.setRsvp).toHaveBeenCalledWith({
      eventId: futureEvent.id,
      status: "going",
    });

    const cancelButton = Array.from(document.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Cancel event"),
    );
    expect(cancelButton).toBeDefined();
    await act(async () => {
      cancelButton!.click();
    });
    expect(state.hook.cancelEvent).toHaveBeenCalledWith(futureEvent.id);
  });
});
