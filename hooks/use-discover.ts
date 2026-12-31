/** Server-authoritative Following relationships and public username search. */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { useAuth } from "@/components/auth/AuthContext";
import { env } from "@/lib/env";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { useDebouncedValue } from "@/hooks/use-debounced-value";

export interface UserSearchResult {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  followerCount: number;
}

export const USER_SEARCH_MIN_LENGTH = 3;
export const USER_SEARCH_DEBOUNCE_MS = 300;

function isGuest(user: { id?: string; uid?: string } | null | undefined): boolean {
  const id = user?.uid ?? user?.id;
  return !id || id.startsWith("guest-") || id.startsWith("guest:");
}

/** Server-owned, desired-state follow mutation shared by follow/unfollow UI. */
function useSetFollowState(following: boolean) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuest(user);
  const mutation = useMutation({
    mutationFn: async (targetUserId: string) => {
      if (guest) throw new Error("Sign in to manage follows");
      if (!env.apiEnabled) {
        throw new Error("Following is not enabled on this deployment.");
      }
      // Removing a follow edge is privacy/relationship erasure: the server
      // explicitly allows `following:false` while the positive-follow release
      // gates are closed, so the client must not block it either. Otherwise a
      // followed account could never be unfollowed after the flag turns off.
      if (following && !env.features.followingFeed) {
        throw new Error("Following is not enabled on this deployment.");
      }
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetchWithTimeout(`${env.apiBaseUrl}/api/discover/follow`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ userId: targetUserId, following }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || `Failed to update follow state (status ${res.status})`);
      }
      const result = await res.json() as { userId?: string; isFollowing?: boolean };
      if (result.userId !== targetUserId || result.isFollowing !== following) {
        throw new Error("Follow state was not confirmed by the server.");
      }
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["discover"] });
      queryClient.invalidateQueries({ queryKey: ["feed"] });
      queryClient.invalidateQueries({ queryKey: ["user-search"] });
      queryClient.invalidateQueries({ queryKey: ["following"] });
    },
  });
  return {
    ...mutation,
    isFeatureEnabled: !guest && env.apiEnabled && env.features.followingFeed,
  };
}

/** Follow a user. Uses the server-authoritative desired-state RPC. */
export function useFollowUser() {
  return useSetFollowState(true);
}

/** Unfollow a user. Uses the same server-authoritative desired-state RPC. */
export function useUnfollowUser() {
  return useSetFollowState(false);
}

/** Current account's UUID-native Following list. */
export function useFollowingUsers() {
  const { user } = useAuth();
  const guest = isGuest(user);
  const ownerId = user?.uid ?? user?.id ?? null;
  const query = useQuery<UserSearchResult[]>({
    queryKey: ["following", ownerId ?? "signed-out"],
    queryFn: async ({ signal }) => {
      if (guest) return [];
      const token = await getVerifiedAuthToken(ownerId);
      const response = await fetchWithTimeout(`${env.apiBaseUrl}/api/discover/following`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal,
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
        const error = new Error(payload?.error || "Following list unavailable") as Error & { status?: number; code?: string };
        error.status = response.status;
        error.code = payload?.code;
        throw error;
      }
      const payload = await response.json() as { following?: UserSearchResult[] };
      if (!Array.isArray(payload.following)) throw new Error("Invalid Following list response.");
      return payload.following;
    },
    staleTime: 30_000,
    retry: false,
    enabled: !guest && env.apiEnabled && env.features.followingFeed,
  });
  return {
    ...query,
    isFeatureEnabled: !guest && env.apiEnabled && env.features.followingFeed,
  };
}

/**
 * Public username search over the discoverability-filtered profile directory.
 *
 * - Requires 3+ characters (matches the server's own minimum).
 * - Debounces keystrokes (300 ms) so typing one username sends one request.
 * - Resolves the deployment API base URL instead of assuming same-origin.
 * - Propagates failures to `error` / `isError` instead of returning `[]`;
 *   an outage must not look like "no people found".
 */
export function useUserSearch(query: string) {
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, USER_SEARCH_DEBOUNCE_MS);
  const shouldQuery = debounced.length >= USER_SEARCH_MIN_LENGTH;
  return useQuery<UserSearchResult[]>({
    queryKey: ["user-search", debounced],
    queryFn: async ({ signal }) => {
      if (!shouldQuery) return [];
      if (!env.apiEnabled) {
        throw new Error("People search is unavailable in this build.");
      }
      const res = await fetchWithTimeout(
        `${env.apiBaseUrl}/api/discover/search-users?q=${encodeURIComponent(debounced)}`,
        { cache: "no-store", signal },
      );
      if (!res.ok) {
        const payload = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || `People search unavailable (status ${res.status})`);
      }
      const data = await res.json() as { results?: unknown };
      if (!Array.isArray(data.results)) throw new Error("Invalid people search response.");
      return data.results as UserSearchResult[];
    },
    staleTime: 30 * 1000,
    retry: false,
    enabled: shouldQuery,
  });
}
