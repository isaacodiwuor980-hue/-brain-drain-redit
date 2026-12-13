import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import type { Reputation, XPEvent } from "../lib/types";
import { idb } from "../lib/db";

/**
 * Historical reputation is local-only and non-authoritative.
 * Unowned legacy counters and events are preserved on disk but withheld.
 */
export function useReputation() {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["reputationData", ownerId ?? "signed-out"];

  const { data: { reputation = null, xpEvents = [] } = {}, isLoading } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return { reputation: null, xpEvents: [] as XPEvent[] };
      const [storedReputation, storedEvents] = await Promise.all([
        idb.getStrict<Reputation>("reputation", "me"),
        idb.getAllStrict<XPEvent>("xp_events"),
      ]);
      return {
        reputation: storedReputation?.localOwnerId === ownerId ? storedReputation : null,
        xpEvents: storedEvents
          .filter((event) => event.localOwnerId === ownerId)
          .sort((a, b) => b.createdAt - a.createdAt),
      };
    },
  });

  // No authoritative score ledger exists yet. Explicitly reject writes instead
  // of persisting unowned or misleading XP/streak changes in local storage.
  const addXPEvent = async (type: XPEvent["type"], _xpGained: number, _description: string): Promise<void> => {
    throw new Error(type === "vote_bonus" ? "Vote rewards unavailable" : "Points temporarily unavailable");
  };
  const updateStreak = async (): Promise<void> => {
    throw new Error("Streak changes temporarily unavailable");
  };

  return { reputation, xpEvents, addXPEvent, updateStreak, isLoading };
}
