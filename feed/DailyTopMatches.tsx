import { CheckCircle2, Handshake, MapPin } from "lucide-react";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { useConfirmMutualHelp, useDailyMatches, type DailyMatch } from "@/hooks/use-matches";
import { useToast } from "@/hooks/use-toast";
import { env } from "@/lib/env";
import { useFollowingUsers, useFollowUser, useUnfollowUser } from "@/hooks/use-discover";

/**
 * HomeFeed "Daily Top Mutual Matches Nearby" (Phase 3, mutual matching).
 *
 * Ship-dark by construction: renders nothing at all whenever a mutual-match
 * gate is off (client flag disabled / query parked) or the ranked list comes
 * back empty — no teaser, no empty-state copy, per the locked Phase 3
 * decision. Each card carries the server's match reasons, matched tags,
 * distance, and the bilateral Confirm Mutual Help control: one side initiates
 * ("Request sent"), the other side's click confirms — only then does trust
 * move (server-side, never serialized here).
 */

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

function formatDistance(metres: number): string {
  return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km away` : `${metres} m away`;
}

function Avatar({ match }: { match: DailyMatch }) {
  if (match.avatarUrl) {
    return (
      <img
        src={match.avatarUrl}
        alt=""
        loading="lazy"
        className="h-9 w-9 rounded-full object-cover border border-border/40"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="h-9 w-9 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-semibold"
    >
      {initials(match.displayName)}
    </span>
  );
}

function ConfirmControl({
  match,
  confirm,
  onToast,
}: {
  match: DailyMatch;
  confirm: ReturnType<typeof useConfirmMutualHelp>;
  onToast: (title: string, description: string) => void;
}) {
  if (match.handshake === "confirmed") {
    return (
      <Badge
        variant="outline"
        className="text-emerald-600 dark:text-emerald-400 border-emerald-500/30 gap-1.5 font-medium"
      >
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
        Mutual help confirmed
      </Badge>
    );
  }
  if (match.handshake === "pending_mine") {
    return (
      <Button variant="outline" size="sm" disabled title="Waiting for the other side to confirm">
        Request sent
      </Button>
    );
  }
  // "none" and "pending_theirs" both confirm — theirs is the click that settles the pair.
  const submitting = confirm.isPending && confirm.variables === match.userId;
  return (
    <Button
      size="sm"
      disabled={submitting}
      onClick={() =>
        confirm.mutate(match.userId, {
          onError: (error: Error) =>
            onToast(
              match.handshake === "pending_theirs"
                ? "Could not confirm mutual help"
                : "Could not send request",
              error.message,
            ),
        })
      }
    >
      <Handshake className="h-4 w-4 mr-1.5" aria-hidden />
      {submitting ? "Confirming…" : "Confirm Mutual Help"}
    </Button>
  );
}

/** One-way follow, separate from the two-sided help request. Hidden while following is off. */
function FollowControl({
  userId,
  onToast,
}: {
  userId: string;
  onToast: (title: string, description: string) => void;
}) {
  const follow = useFollowUser();
  const unfollow = useUnfollowUser();
  const following = useFollowingUsers();
  if (!follow.isFeatureEnabled) return null;
  const isFollowing = following.data?.some((user) => user.id === userId) ?? false;
  const action = isFollowing ? unfollow : follow;
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={isFollowing}
      disabled={action.isPending || following.isLoading}
      onClick={() =>
        action.mutate(userId, {
          onError: (error: Error) => onToast("Could not update follow", error.message),
        })
      }
    >
      {isFollowing ? "Following" : "Follow"}
    </Button>
  );
}

export function DailyTopMatches() {
  const { data: matches } = useDailyMatches(5);
  const confirm = useConfirmMutualHelp();
  const { toast } = useToast();

  // Gates off / loading / error / empty list → strictly nothing rendered.
  if (!matches || matches.length === 0) return null;

  return (
    <section
      aria-label="Daily Top Mutual Matches Nearby"
      className="p-4 border-b border-border/40"
    >
      <div className="flex items-center gap-2 mb-3">
        <Handshake className="h-4 w-4 text-primary" aria-hidden />
        <h2 className="text-sm font-semibold">Daily Top Mutual Matches Nearby</h2>
      </div>

      <ul className="space-y-3">
        {matches.map((match) => (
          <li
            key={match.userId}
            className="rounded-xl border border-border/40 bg-card p-3 space-y-2"
          >
            <div className="flex items-center gap-3">
              <Avatar match={match} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-sm font-semibold truncate">{match.displayName}</span>
                  <span className="text-xs text-muted-foreground truncate">@{match.username}</span>
                  {match.isMutual && (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                      two-way
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{Math.round(match.score * 100)}% match</span>
                  {match.distanceMeters !== null && (
                    <span className="inline-flex items-center gap-0.5">
                      <MapPin className="h-3 w-3" aria-hidden />
                      {formatDistance(match.distanceMeters)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {match.reasons.length > 0 && (
              <ul className="list-disc pl-4 text-xs text-muted-foreground space-y-0.5">
                {match.reasons.slice(0, 3).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}

            {(match.youGet?.length || match.theyGet?.length) ? (
              <dl className="text-xs grid grid-cols-[auto_1fr] gap-x-2">
                {match.youGet?.length ? (<><dt className="font-semibold">You get</dt><dd>{match.youGet.join(", ").replaceAll("_", " ")}</dd></>) : null}
                {match.theyGet?.length ? (<><dt className="font-semibold">They get</dt><dd>{match.theyGet.join(", ").replaceAll("_", " ")}</dd></>) : null}
              </dl>
            ) : null}

            {match.matchedTags.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {match.matchedTags.slice(0, 4).map((tag) => (
                  <Badge key={tag} variant="outline" className="text-[10px] font-normal">
                    {tag}
                  </Badge>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              {env.apiEnabled && env.features.followingFeed && (
                <FollowControl
                  userId={match.userId}
                  onToast={(title, description) => toast({ title, description, variant: "destructive" })}
                />
              )}
              <ConfirmControl
                match={match}
                confirm={confirm}
                onToast={(title, description) => toast({ title, description, variant: "destructive" })}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
