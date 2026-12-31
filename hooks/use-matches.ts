/** Daily mutual matches + the bilateral Confirm Mutual Help handshake. */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { useAuth } from "@/components/auth/AuthContext";
import { env } from "@/lib/env";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

export type HandshakeState = "none" | "pending_mine" | "pending_theirs" | "confirmed";

export interface DailyMatch {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  score: number;
  breakdown: {
    mutualUtility: number;
    proximity: number;
    oceanAndStyle: number;
    chronotype: number;
    trust: number;
  };
  isMutual: boolean;
  matchedTags: string[];
  /** Topics they offer that you need, and the reverse. */
  youGet?: string[];
  theyGet?: string[];
  distanceMeters: number | null;
  reasons: string[];
  handshake: HandshakeState;
}

function isGuest(user: { id?: string; uid?: string } | null | undefined): boolean {
  const id = user?.uid ?? user?.id;
  return !id || id.startsWith("guest-") || id.startsWith("guest:");
}

/** Client-side ship-dark gate: API base + VITE_ENABLE_MUTUAL_MATCH + signed-in owner. */
function useMatchesGate() {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuest(user);
  const enabled = Boolean(env.apiEnabled && env.features.mutualMatch && ownerId && !guest);
  return { ownerId, guest, enabled };
}

/**
 * Ranked daily matches for the HomeFeed module. Disabled entirely (no
 * fetch, no loading state) whenever a gate is off — the component renders
 * nothing in that case. A server 404 (feature gated off upstream) resolves
 * to an empty list rather than an error, so gate drift also renders dark.
 */
export function useDailyMatches(limit = 5) {
  const { ownerId, enabled } = useMatchesGate();
  return useQuery<DailyMatch[]>({
    queryKey: ["daily_matches", ownerId, limit],
    enabled,
    staleTime: 5 * 60_000, // "daily" ranking — avoid refetch churn per navigation.
    retry: false,
    queryFn: async ({ signal }) => {
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetchWithTimeout(`${env.apiBaseUrl ?? ""}/api/matches/daily?limit=${limit}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (res.status === 404) {
        void res.body?.cancel?.().catch(() => undefined);
        return [];
      }
      if (!res.ok) {
        void res.body?.cancel?.().catch(() => undefined);
        throw new Error(`Matches unavailable (status ${res.status})`);
      }
      const payload = await res.json() as { matches?: DailyMatch[] } | null;
      if (!payload || !Array.isArray(payload.matches)) {
        throw new Error("Matches response could not be confirmed.");
      }
      return payload.matches;
    },
  });
}

/**
 * One Confirm Mutual Help click. The server decides the outcome:
 * "initiated" (now waiting on the other side) or "confirmed" (both sides
 * clicked — trust moved +0.05 each, capped at 1.0, never returned to the
 * client). Either way the daily list is invalidated so the pressed state,
 * label, and reasons come back authoritative from the next read.
 */
export function useConfirmMutualHelp() {
  const queryClient = useQueryClient();
  const { ownerId, guest, enabled } = useMatchesGate();
  return useMutation({
    mutationFn: async (userId: string) => {
      if (guest) throw new Error("Sign in to confirm mutual help.");
      if (!enabled) {
        throw new Error("Mutual matching is not enabled on this deployment.");
      }
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetchWithTimeout(`${env.apiBaseUrl ?? ""}/api/matches/handshake`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ userId }),
      });
      const payload = await res.json().catch(() => null) as
        | { status?: string; error?: string }
        | null;
      if (!res.ok) {
        throw new Error(payload?.error || `Handshake failed (status ${res.status})`);
      }
      if (
        payload?.status !== "initiated" &&
        payload?.status !== "confirmed" &&
        payload?.status !== "already_confirmed"
      ) {
        throw new Error("Handshake outcome was not confirmed by the server.");
      }
      return { userId, status: payload.status };
    },
    onSuccess: () => {
      // Prefix match invalidates every limit variant of the daily list.
      queryClient.invalidateQueries({ queryKey: ["daily_matches"] });
    },
  });
}
