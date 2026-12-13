import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api-client";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { isGuestUser } from "@/lib/user-data";
import { getWeightedVoteState, setWeightedVote } from "@/lib/api/weighted-votes";
import type { WeightedVoteDirection, WeightedVoteState, WeightedVoteTargetType, WeightedVoteTier } from "@/lib/api/weighted-votes";
import { weightedVoteTargetAvailable } from "@/lib/weighted-vote-availability";
import { useAuth } from "@/components/auth/AuthContext";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useToast } from "@/hooks/use-toast";

/**
 * A write can commit even when the client receives a timeout or upstream error.
 * Re-read the caller's own state before allowing another choice after any
 * uncertain outcome; never retry the write automatically.
 */
export function shouldReconcileWeightedVoteError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status === 408 || error.status === 409 ||
    error.status === 429 || error.status >= 500;
}

export function weightedVoteQueryKey(
  ownerId: string | null,
  targetId: string,
  targetType: WeightedVoteTargetType = "post",
) {
  return ["weighted-vote", ownerId ?? "signed-out", targetType, targetId] as const;
}

function operationId(): string {
  if (typeof crypto === "undefined" || typeof crypto.randomUUID !== "function") {
    throw new Error("Secure operation IDs are unavailable in this browser.");
  }
  return crypto.randomUUID();
}

/**
 * Server-authoritative weighted vote state for either a post or comment.
 * Local IndexedDB snapshots are never used as the source of truth. Every
 * write carries the last server revision and a unique operation ID.
 */
export function useWeightedVoteTarget(targetType: WeightedVoteTargetType, targetId: string, active = true) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { toast } = useToast();
  const online = useOnlineStatus();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = useMemo(
    () => weightedVoteQueryKey(ownerId, targetId, targetType),
    [ownerId, targetId, targetType],
  );
  const enabled = Boolean(active && ownerId && !isGuestUser(user) && online === "online" && weightedVoteTargetAvailable(targetType));

  const query = useQuery<WeightedVoteState>({
    queryKey,
    queryFn: async ({ signal }) => {
      const token = await getVerifiedAuthToken(ownerId);
      return getWeightedVoteState(targetType, targetId, token, signal);
    },
    enabled,
    staleTime: 20_000,
    retry: false,
    refetchOnWindowFocus: true,
  });

  const mutation = useMutation({
    mutationFn: async (input: { direction: WeightedVoteDirection | null; tier: WeightedVoteTier | null }) => {
      if (!ownerId || !enabled) throw new Error("Weighted voting is unavailable.");
      const token = await getVerifiedAuthToken(ownerId);
      const current = queryClient.getQueryData<WeightedVoteState>(queryKey) ??
        await getWeightedVoteState(targetType, targetId, token);
      if (current.status !== "ready") {
        throw new Error("This item's existing vote needs review before it can be changed.");
      }
      return setWeightedVote(targetType, targetId, {
        ...input,
        expectedRevision: current.revision,
        operationId: operationId(),
      }, token);
    },
    onSuccess: (result) => {
      queryClient.setQueryData<WeightedVoteState>(queryKey, {
        targetType,
        targetId,
        revision: result.revision,
        status: "ready",
        reaction: result.direction && result.tier
          ? { direction: result.direction, tier: result.tier }
          : null,
      });
    },
    onError: (error) => {
      const reconcile = shouldReconcileWeightedVoteError(error);
      if (reconcile) {
        void queryClient.invalidateQueries({ queryKey, exact: true });
      }
      toast({
        title: reconcile ? "Checking vote status" : "Vote not updated",
        description: reconcile
          ? "The request may have reached the server. Your saved position will be checked before another choice."
          : error instanceof Error ? error.message : "The server did not confirm the vote.",
        variant: "destructive",
      });
    },
  });

  return {
    state: query.data,
    isLoading: enabled && query.isLoading,
    isFetching: query.isFetching,
    isSubmitting: mutation.isPending,
    isAvailable: enabled && !query.isError,
    isNeedsReview: query.data?.status === "needs_review",
    submit: mutation.mutateAsync,
    refresh: query.refetch,
  };
}

export function useWeightedPostVote(postId: string) {
  return useWeightedVoteTarget("post", postId);
}

export function useWeightedCommentVote(commentId: string, active = false) {
  // Comment threads can contain many replies. Fetch the own-state only when
  // the reader opens that reply's vote control, avoiding one request per row.
  return useWeightedVoteTarget("comment", commentId, active);
}
