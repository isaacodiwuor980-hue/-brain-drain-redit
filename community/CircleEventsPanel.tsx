import { useEffect, useState, type FormEvent } from "react";
import { CalendarDays, MapPin, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCircleEvents } from "@/hooks/use-circle-events";
import type { SharedCircleEvent, SharedCircleEventInput, SharedCircleRsvpStatus } from "@/lib/api/communities";

interface CircleEventsPanelProps {
  communityId: string;
  sharedCircle: boolean;
}

function dateTimeLabel(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Time unavailable";
}

function EventCard({
  event,
  nowMs,
  onRsvp,
  onCancel,
  isSettingRsvp,
  isCancelling,
}: {
  event: SharedCircleEvent;
  nowMs: number;
  onRsvp: (eventId: string, status: SharedCircleRsvpStatus) => void;
  onCancel: (eventId: string) => void;
  isSettingRsvp: boolean;
  isCancelling: boolean;
}) {
  const isClosed = event.status !== "scheduled" || Date.parse(event.startsAt) <= nowMs;
  return (
    <article className="rounded-2xl border bg-card p-4" aria-label={event.title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold leading-tight">{event.title}</h3>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />{dateTimeLabel(event.startsAt)}</span>
            {event.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{event.location}</span>}
          </div>
        </div>
        <Badge variant={event.status === "cancelled" ? "destructive" : "secondary"}>
          {event.status === "cancelled" ? "Cancelled" : "Upcoming"}
        </Badge>
      </div>
      {event.description && <p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">{event.description}</p>}
      <p className="mt-2 text-xs text-muted-foreground">Ends {dateTimeLabel(event.endsAt)}</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" />{event.rsvpCounts.going} going</span>
          <span>{event.rsvpCounts.interested} interested</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant={event.viewerRsvp === "going" ? "default" : "outline"}
            aria-pressed={event.viewerRsvp === "going"}
            disabled={isClosed || isSettingRsvp}
            onClick={() => onRsvp(event.id, event.viewerRsvp === "going" ? "not_going" : "going")}
          >
            {event.viewerRsvp === "going" ? "Going" : "I'm going"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={event.viewerRsvp === "interested" ? "secondary" : "outline"}
            aria-pressed={event.viewerRsvp === "interested"}
            disabled={isClosed || isSettingRsvp}
            onClick={() => onRsvp(event.id, event.viewerRsvp === "interested" ? "not_going" : "interested")}
          >
            Interested
          </Button>
          {event.viewerCanManage && event.status === "scheduled" && (
            <Button type="button" size="sm" variant="ghost" disabled={isCancelling} onClick={() => onCancel(event.id)}>
              Cancel event
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}

export function CircleEventsPanel({ communityId, sharedCircle }: CircleEventsPanelProps) {
  const {
    events,
    isLoading,
    error,
    isEnabled,
    isCreating,
    isCancelling,
    isSettingRsvp,
    createEvent,
    cancelEvent,
    setRsvp,
    refetch,
  } = useCircleEvents(communityId, sharedCircle);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [location, setLocation] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setActionError(null);
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    if (!title.trim() || title.trim().length < 3) {
      setFormError("Enter an event title with at least three characters.");
      return;
    }
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      setFormError("Choose a valid start and end time.");
      return;
    }
    if (start.getTime() < Date.now() - 5 * 60_000) {
      setFormError("The event must start in the future.");
      return;
    }
    if (end.getTime() - start.getTime() > 7 * 24 * 60 * 60_000) {
      setFormError("An event cannot last longer than seven days.");
      return;
    }
    const input: SharedCircleEventInput = {
      title: title.trim(),
      description,
      location: location.trim(),
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
    };
    try {
      await createEvent(input);
      setTitle("");
      setDescription("");
      setLocation("");
      setStartsAt("");
      setEndsAt("");
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "The event could not be created.");
    }
  };

  const handleRsvp = async (eventId: string, status: SharedCircleRsvpStatus) => {
    setActionError(null);
    try {
      await setRsvp({ eventId, status });
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Your RSVP could not be saved.");
    }
  };

  const handleCancel = async (eventId: string) => {
    setActionError(null);
    try {
      await cancelEvent(eventId);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "The event could not be cancelled.");
    }
  };

  if (!sharedCircle) {
    return (
      <div className="rounded-2xl border border-dashed p-6 text-center">
        <CalendarDays className="mx-auto h-8 w-8 text-muted-foreground" />
        <h2 className="mt-3 font-semibold">Circle Events</h2>
        <p className="mt-1 text-sm text-muted-foreground">Events are available only in shared Circles so every member sees the same schedule and RSVPs.</p>
      </div>
    );
  }

  if (!isEnabled) {
    return (
      <div className="rounded-2xl border border-dashed p-6 text-center">
        <CalendarDays className="mx-auto h-8 w-8 text-muted-foreground" />
        <h2 className="mt-3 font-semibold">Circle Events are not enabled yet</h2>
        <p className="mt-1 text-sm text-muted-foreground">The event schema and authorization path are being prepared. Events stay unavailable until the database migration and two-account security checks are accepted.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border bg-card p-4">
        <div className="mb-4">
          <h2 className="font-semibold">Create an event</h2>
          <p className="mt-1 text-xs text-muted-foreground">Plan a shared session, meetup or working block for Circle members.</p>
        </div>
        <form className="space-y-3" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="circle-event-title">Event title</Label>
            <Input id="circle-event-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required placeholder="What are we meeting for?" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="circle-event-description">Description</Label>
            <Textarea id="circle-event-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={3000} rows={3} placeholder="Share the goal, agenda or preparation." />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="circle-event-location">Location or meeting link</Label>
            <Input id="circle-event-location" value={location} onChange={(event) => setLocation(event.target.value)} maxLength={200} placeholder="Optional location" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="circle-event-start">Starts</Label>
              <Input id="circle-event-start" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="circle-event-end">Ends</Label>
              <Input id="circle-event-end" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} required />
            </div>
          </div>
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={isCreating}>{isCreating ? "Creating…" : "Create event"}</Button>
          </div>
        </form>
      </section>

      {actionError && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{actionError}</p>}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Upcoming events</h2>
          <p className="text-xs text-muted-foreground">{events.length} {events.length === 1 ? "event" : "events"}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => void refetch()}>Refresh</Button>
      </div>
      {isLoading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading Circle events…</p>
      ) : error ? (
        <div className="rounded-xl border p-4 text-sm">
          <p className="text-destructive">{error instanceof Error ? error.message : "Circle events are unavailable."}</p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void refetch()}>Retry</Button>
        </div>
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No upcoming events. Create the first one for this Circle.</div>
      ) : (
        <div className="space-y-3">
          {events.map((event) => (
            <EventCard
              key={event.id}
              event={event}
              nowMs={nowMs}
              onRsvp={handleRsvp}
              onCancel={handleCancel}
              isSettingRsvp={isSettingRsvp}
              isCancelling={isCancelling}
            />
          ))}
        </div>
      )}
    </div>
  );
}
