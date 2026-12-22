import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * B/C/D: Membership-state-aware button.
 *
 * Renders the correct primary action based on joinStatus + privacy:
 *   not_member + public     → "Join" (immediate)
 *   not_member + restricted → "Request to join"
 *   not_member + private    → "Invite-only" (disabled)
 *   pending                 → "Cancel request"
 *   member                  → "Joined ✓" + "Leave Circle"
 *   restricted              → "Restricted" (disabled)
 *
 * Shared by the Circles list cards and the Circle page so the same Circle never
 * offers two different primary actions.
 */
export function MembershipButton({
  community,
  isJoining,
  isLeaving,
  isCancelling,
  onJoin,
  onLeave,
  onCancelRequest,
}: {
  community: { id: string; name: string; privacy?: string; joinStatus?: string };
  isJoining: boolean;
  isLeaving: boolean;
  isCancelling: boolean;
  onJoin: () => void;
  onLeave: () => void;
  onCancelRequest: () => void;
}) {
  const status = community.joinStatus ?? "not_member";
  const privacy = community.privacy ?? "public";
  const busy = isJoining || isLeaving || isCancelling;

  // On the list, the card itself opens the Circle; keep the button from
  // bubbling that click. On the Circle page this is simply a no-op.
  const stop = (e: React.MouseEvent | React.KeyboardEvent) => e.stopPropagation();

  if (status === "member") {
    return (
      <div className="flex gap-1">
        <Button
          variant="secondary"
          size="sm"
          className="flex-1 rounded-full"
          disabled={busy}
          onClick={stop}
        >
          Joined ✓
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="rounded-full text-muted-foreground hover:text-destructive text-xs px-2"
          disabled={busy || isLeaving}
          onClick={(e) => {
            stop(e);
            onLeave();
          }}
          title="Leave circle"
        >
          {isLeaving ? <Loader2 className="w-3 h-3 animate-spin" /> : "Leave"}
        </Button>
      </div>
    );
  }

  if (status === "pending") {
    return (
      <Button
        variant="outline"
        size="sm"
        className="w-full rounded-full"
        disabled={busy || isCancelling}
        onClick={(e) => {
          stop(e);
          onCancelRequest();
        }}
      >
        {isCancelling ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
        Cancel request
      </Button>
    );
  }

  if (status === "restricted") {
    return (
      <Button variant="outline" size="sm" className="w-full rounded-full" disabled>
        Restricted
      </Button>
    );
  }

  // not_member
  if (privacy === "private") {
    return (
      <Button variant="outline" size="sm" className="w-full rounded-full" disabled>
        Invite-only
      </Button>
    );
  }

  if (privacy === "restricted") {
    return (
      <Button
        variant="default"
        size="sm"
        className="w-full rounded-full"
        disabled={busy || isJoining}
        onClick={(e) => {
          stop(e);
          onJoin();
        }}
      >
        {isJoining ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
        Request to join
      </Button>
    );
  }

  return (
    <Button
      variant="default"
      size="sm"
      className="w-full rounded-full"
      disabled={busy || isJoining}
      onClick={(e) => {
        stop(e);
        onJoin();
      }}
    >
      {isJoining ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
      Join
    </Button>
  );
}
