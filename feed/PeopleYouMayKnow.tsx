import { ShieldCheck, Users } from "lucide-react";

/**
 * Circle-based people suggestions are deliberately paused until the shared
 * Circle membership and visibility service is deployed and verified.
 * Do not fall back to legacy topic-follow overlap: Topics are an internal
 * classification only, not the product's community-discovery model.
 */
export function PeopleYouMayKnow() {
  return (
    <section
      aria-label="Circle-based people discovery"
      role="status"
      aria-live="polite"
      className="rounded-xl border border-border/50 bg-background/50 p-4"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted">
          <Users className="h-5 w-5 text-muted-foreground" />
        </div>
        <h3 className="min-w-0 flex-1 text-sm font-semibold">Circle-based people discovery</h3>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" />
          Paused
        </span>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Suggestions will come from people in your Circles once shared Circle membership is switched on.
      </p>
    </section>
  );
}
