import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Award } from "lucide-react";
import { useAuth } from "@/components/auth/AuthContext";
import { Button } from "@/components/ui/button";
import { fetchLeaderboard, type LeaderboardWindow } from "@/lib/api/leaderboard";
import { env } from "@/lib/env";

const WINDOWS: { value: LeaderboardWindow; label: string }[] = [
  { value: "daily", label: "Today" },
  { value: "weekly", label: "This week" },
  { value: "all_time", label: "All time" },
];

/** Shows exactly what the server's points ledger says, or says why it can't. */
export function LeaderboardPanel() {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const [window, setWindow] = useState<LeaderboardWindow>("weekly");
  const signedIn = Boolean(ownerId && !ownerId.startsWith("guest"));
  const enabled = env.apiEnabled && env.features.xpLeaderboard;
  const board = useQuery({
    queryKey: ["xp-leaderboard", ownerId, window],
    enabled: enabled && signedIn,
    queryFn: () => fetchLeaderboard(window, ownerId!),
    retry: 1,
  });

  if (!enabled || !signedIn) {
    return (
      <div className="max-w-2xl mx-auto rounded-2xl border border-dashed p-8 text-center space-y-3" role="status">
        <Award className="w-10 h-10 mx-auto text-muted-foreground" />
        <h2 className="text-xl font-semibold">Leaderboard unavailable</h2>
        <p className="text-sm text-muted-foreground">
          {enabled
            ? "Sign in to see the ranking."
            : "Points and rankings are not switched on yet, so no sample standings are displayed."}
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="flex gap-2" role="group" aria-label="Ranking period">
        {WINDOWS.map((w) => (
          <Button key={w.value} size="sm" variant={w.value === window ? "default" : "outline"} aria-pressed={w.value === window} onClick={() => setWindow(w.value)}>
            {w.label}
          </Button>
        ))}
      </div>
      {board.isLoading ? (
        <p className="text-sm text-muted-foreground" role="status">Loading ranking…</p>
      ) : board.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-muted-foreground">The ranking couldn't be loaded.</p>
          <Button size="sm" variant="outline" onClick={() => void board.refetch()}>Try again</Button>
        </div>
      ) : !board.data?.length ? (
        <p className="text-sm text-muted-foreground" role="status">No points earned in this period yet.</p>
      ) : (
        <ol className="rounded-2xl border divide-y">
          {board.data.map((row) => (
            <li key={row.ownerId} className={`flex items-center gap-3 px-4 py-3 ${row.ownerId === ownerId ? "bg-primary/10" : ""}`}>
              <span className="w-8 text-sm font-semibold">#{row.rank}</span>
              <span className="min-w-0 flex-1 truncate text-sm">
                {row.ownerId === ownerId ? "You" : (row.displayName ?? "Member")}
              </span>
              <span className="text-sm font-semibold">{row.score.toLocaleString()} XP</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
