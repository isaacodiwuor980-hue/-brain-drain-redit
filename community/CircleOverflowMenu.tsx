import { useEffect, useState } from "react";
import { ChevronDown, Link2, LogOut, MoreHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CIRCLE_NOTIFICATION_NOTICE,
  CIRCLE_NOTIFICATION_OPTIONS,
  readCircleNotificationLevel,
  writeCircleNotificationLevel,
  type CircleNotificationLevel,
} from "@/lib/circle-notifications";

/**
 * The Circle's own overflow menu, following the reference group menu grammar:
 * a collapsed "Circle menu" row that expands into a list of actions.
 *
 * Only three of the reference actions are real here — copy link, notification
 * preference, leave Circle. The two that need server-side membership or
 * moderation state are listed with the reason they cannot run, never as dead
 * switches.
 */

export interface CircleOverflowMenuProps {
  circleId: string;
  isMember: boolean;
  isLeaving?: boolean;
  onCopyLink: () => void;
  onLeave: () => void;
  /** Fired after a preference write so the caller can confirm or report failure. */
  onNotificationChange?: (level: CircleNotificationLevel, saved: boolean) => void;
}

export function CircleOverflowMenu({
  circleId,
  isMember,
  isLeaving = false,
  onCopyLink,
  onLeave,
  onNotificationChange,
}: CircleOverflowMenuProps) {
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<CircleNotificationLevel>(() =>
    readCircleNotificationLevel(circleId),
  );

  // If a parent reuses this instance for another Circle (rather than keying it),
  // the stored level must follow the Circle, not the previous render.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-read the stored level when the Circle prop changes.
    setLevel(readCircleNotificationLevel(circleId));
  }, [circleId]);

  const chooseLevel = (next: CircleNotificationLevel) => {
    setLevel(next);
    const saved = writeCircleNotificationLevel(circleId, next);
    onNotificationChange?.(next, saved);
  };

  return (
    <div className="rounded-[16px] border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="circle-menu-panel"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-sm font-medium"
      >
        <span className="flex items-center gap-2">
          <MoreHorizontal className="h-4 w-4" />
          Circle menu
        </span>
        <ChevronDown
          className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div id="circle-menu-panel" className="divide-y border-t">
          <button
            type="button"
            onClick={onCopyLink}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
          >
            <span className="space-y-0.5">
              <span className="flex items-center gap-2 text-sm font-medium">
                <Link2 className="h-4 w-4" />
                Copy link
              </span>
              <span className="block text-[11px] text-muted-foreground">
                Copy this Circle&apos;s address to share it.
              </span>
            </span>
            <span className="text-xs font-medium text-primary">Copy</span>
          </button>

          <fieldset className="space-y-2 px-4 py-3">
            <legend className="text-sm font-medium">Notifications</legend>
            <div className="space-y-2">
              {CIRCLE_NOTIFICATION_OPTIONS.map((option) => (
                <label
                  key={option.level}
                  className="flex cursor-pointer items-start gap-2 rounded-[12px] border p-2"
                >
                  <input
                    type="radio"
                    name={`circle-notification-${circleId}`}
                    value={option.level}
                    checked={level === option.level}
                    onChange={() => chooseLevel(option.level)}
                    className="mt-1"
                  />
                  <span className="space-y-0.5">
                    <span className="block text-sm font-medium">{option.label}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {option.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">{CIRCLE_NOTIFICATION_NOTICE}</p>
          </fieldset>

          {isMember && (
            <button
              type="button"
              disabled={isLeaving}
              aria-busy={isLeaving || undefined}
              onClick={onLeave}
              className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-destructive disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <LogOut className="h-4 w-4" />
              {isLeaving ? "Leaving…" : "Leave Circle"}
            </button>
          )}

          <UnavailableRow
            label="Manage your content"
            reason="Editing or removing your Circle posts needs server-side moderation operations, which are gate-frozen in this build."
          />
          <UnavailableRow
            label="Unfollow or pause"
            reason="Circle activity is not delivered to a feed on this device, so there is nothing to unfollow or pause."
          />
        </div>
      )}
    </div>
  );
}

function UnavailableRow({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-[11px] text-muted-foreground">{reason}</p>
      </div>
      <Badge variant="outline" className="shrink-0 text-muted-foreground">
        Not available
      </Badge>
    </div>
  );
}
