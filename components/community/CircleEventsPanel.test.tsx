import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

beforeEach(() => {
  vi.clearAllMocks();
  state.hook.events = [];
  state.hook.isLoading = false;
  state.hook.error = null;
  state.hook.isEnabled = true;
  state.hook.isCreating = false;
  state.hook.isCancelling = false;
  state.hook.isSettingRsvp = false;
});

describe("CircleEventsPanel", () => {
  it("does not pretend device-only Circles have shared event data", () => {
    render(<CircleEventsPanel communityId="circle-1" sharedCircle={false} />);
    expect(screen.getByText("Events are available only in shared Circles so every member sees the same schedule and RSVPs.")).toBeTruthy();
    expect(screen.queryByLabelText("Event title")).toBeNull();
  });

  it("keeps event creation hidden while the shared feature gate is closed", () => {
    state.hook.isEnabled = false;
    render(<CircleEventsPanel communityId="circle-1" sharedCircle />);
    expect(screen.getByText("Circle Events are not enabled yet")).toBeTruthy();
    expect(screen.queryByLabelText("Event title")).toBeNull();
  });

  it("creates an event from validated local date-time inputs", async () => {
    render(<CircleEventsPanel communityId="circle-1" sharedCircle />);
    fireEvent.change(screen.getByLabelText("Event title"), { target: { value: "Research session" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Bring one question." } });
    fireEvent.change(screen.getByLabelText("Location or meeting link"), { target: { value: "Online" } });
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2027-01-01T10:00" } });
    fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "2027-01-01T11:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    await waitFor(() => expect(state.hook.createEvent).toHaveBeenCalledWith({
      title: "Research session",
      description: "Bring one question.",
      location: "Online",
      startsAt: new Date("2027-01-01T10:00").toISOString(),
      endsAt: new Date("2027-01-01T11:00").toISOString(),
    }));
  });

  it("shows RSVP counts and sends member RSVP and creator cancellation actions", async () => {
    state.hook.events = [futureEvent];
    render(<CircleEventsPanel communityId="circle-1" sharedCircle />);
    expect(screen.getByText("2 going")).toBeTruthy();
    expect(screen.getByText("1 interested")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "I'm going" }));
    await waitFor(() => expect(state.hook.setRsvp).toHaveBeenCalledWith({
      eventId: futureEvent.id,
      status: "going",
    }));

    fireEvent.click(screen.getByRole("button", { name: "Cancel event" }));
    await waitFor(() => expect(state.hook.cancelEvent).toHaveBeenCalledWith(futureEvent.id));
  });
});
