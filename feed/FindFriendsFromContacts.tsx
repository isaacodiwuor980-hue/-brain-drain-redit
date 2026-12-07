import { Phone, ShieldCheck } from "lucide-react";

/**
 * Contact matching is intentionally paused. The previous client-side
 * per-user-salt hash scheme cannot match records across accounts, and its
 * discovery endpoint is not mounted. Do not re-enable without a reviewed
 * privacy-preserving matching protocol and a real API implementation.
 */
export function FindFriendsFromContacts() {
  return (
    <div
      role="status"
      aria-disabled="true"
      className="w-full flex items-center gap-3 p-3 rounded-xl border border-border/50 bg-background/50 opacity-75"
    >
      <div className="flex-shrink-0 h-10 w-10 rounded-full bg-muted flex items-center justify-center">
        <Phone className="h-5 w-5 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground">Find friends from contacts</p>
        <p className="text-xs text-muted-foreground">
          Temporarily paused while secure contact matching is implemented
        </p>
      </div>
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
        <ShieldCheck className="h-3.5 w-3.5" />
        Paused
      </span>
    </div>
  );
}
