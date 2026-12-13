import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { useFollowingUsers, useUnfollowUser } from "@/hooks/use-discover";
import { Loader2, UserMinus, Users } from "lucide-react";

export function FollowingList() {
  const { data = [], isLoading, error, isFeatureEnabled } = useFollowingUsers();
  const unfollow = useUnfollowUser();
  const errorCode = (error as (Error & { code?: string }) | null)?.code;
  const errorStatus = (error as (Error & { status?: number }) | null)?.status;

  return (
    <section aria-label="People you follow" className="rounded-xl border border-border/50 bg-background/50 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Users className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-semibold">People you follow</h3>
        <span className="ml-auto text-xs text-muted-foreground">{data.length}</span>
      </div>
      {isLoading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your Following list…
        </div>
      ) : !isFeatureEnabled ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          Following management is not enabled on this deployment yet.
        </p>
      ) : error ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          {errorCode === "FEATURE_DISABLED" || errorStatus === 404
            ? "Following management is not enabled on this deployment yet."
            : "Your Following list could not be loaded. Check your connection and try again."}
        </p>
      ) : data.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">You are not following anyone yet.</p>
      ) : (
        <div className="space-y-2">
          {data.map((person) => (
            <div key={person.id} className="flex items-center gap-3 rounded-lg border border-border/40 p-3">
              <Avatar className="h-9 w-9">
                <AvatarImage src={person.avatarUrl ?? undefined} alt={person.displayName} />
                <AvatarFallback>{person.displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{person.displayName}</p>
                <p className="truncate text-xs text-muted-foreground">@{person.username}</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={unfollow.isPending}
                onClick={() => unfollow.mutate(person.id)}
                aria-label={`Unfollow ${person.displayName}`}
              >
                {unfollow.isPending && unfollow.variables === person.id
                  ? <Loader2 className="h-3 w-3 animate-spin" />
                  : <><UserMinus className="mr-1 h-3 w-3" />Unfollow</>}
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
