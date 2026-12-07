/**
 * use-discover.ts — Phase 3 (Topic Suggestions) + Phase 4 (Username Search)
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { useAuth } from "@/components/auth/AuthContext";
import { env } from "@/lib/env";

export interface SuggestedUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  followerCount: number;
  overlap: number;
}

export interface UserSearchResult {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  followerCount: number;
}

function isGuest(user: { id?: string; uid?: string } | null | undefined): boolean {
  const id = user?.uid ?? user?.id;
  return !id || id.startsWith("guest-") || id.startsWith("guest:");
}

/** Phase 3 — users who follow the same topics, ranked by overlap. */
export function useDiscoverByTopics(limit = 20) {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuest(user);
  return useQuery<SuggestedUser[]>({
    queryKey: ["discover", "by-topics", limit, ownerId ?? "signed-out"],
    queryFn: async () => {
      if (guest) return [];
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetch(`/api/discover/by-topics?limit=${limit}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.suggestions ?? [];
    },
    staleTime: 30 * 1000,
    gcTime: 5 * 60 * 1000,
    enabled: !guest,
  });
}

/** Current user's follower count (gates the PeopleYouMayKnow widget). */
export function useFollowerCount() {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuest(user);
  return useQuery<number>({
    queryKey: ["discover", "follower-count", ownerId ?? "signed-out"],
    queryFn: async () => {
      if (guest) return 0;
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetch("/api/discover/follower-count", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return 0;
      const data = await res.json();
      return data.followerCount ?? 0;
    },
    staleTime: 60 * 1000,
    enabled: !guest,
  });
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
      if (!env.apiEnabled || !env.features.followingFeed) {
        throw new Error("Following is not enabled on this deployment.");
      }
      const token = await getVerifiedAuthToken(ownerId);
      const res = await fetch("/api/discover/follow", {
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
  });  return {
    ...mutation,
    isFeatureEnabled: env.apiEnabled && env.features.followingFeed,
  };
}

/** Follow a user. Invalidates discover and feed queries on success. */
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
    queryFn: async () => {
      if (guest) return [];
      const token = await getVerifiedAuthToken(ownerId);
      const response = await fetch("/api/discover/following", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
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

/** Phase 4 — debounced username search. Requires 3+ chars. */
export function useUserSearch(query: string) {
  const trimmed = query.trim();
  const shouldQuery = trimmed.length >= 3;
  return useQuery<UserSearchResult[]>({
    queryKey: ["user-search", trimmed],
    queryFn: async () => {
      if (!shouldQuery) return [];
      const res = await fetch(`/api/discover/search-users?q=${encodeURIComponent(trimmed)}`);
      if (!res.ok) return [];
      const data = await res.json();
      return data.results ?? [];
    },
    staleTime: 30 * 1000,
    enabled: shouldQuery,
  });
}
