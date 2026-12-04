import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { getAuthSession } from "@/lib/auth-token";
import { env } from "@/lib/env";
import { ApiError } from "@/lib/api-client";
import { useOnlineStatus } from "@/hooks/use-online-status";
import {
  getMyAgreement,
  removeMyAgreement,
  setMyAgreement,
  type AgreementChoice,
  type AgreementTarget,
  type MyAgreement,
} from "@/lib/api/agreement";

function isUncertain(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function weightedAgreementQueryKey(target: AgreementTarget, ownerId: string | null) {
  return ["weighted-agreement", target.type, target.postId, target.type === "comment" ? target.commentId : null, ownerId ?? "signed-out"] as const;
}

export function useWeightedAgreement(target: AgreementTarget) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const onlineStatus = useOnlineStatus();
  const queryKey = weightedAgreementQueryKey(target, ownerId);
  const [pendingVerification, setPendingVerification] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<AgreementChoice | null>(null);

  const ownState = useQuery<MyAgreement | null>({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return null;
      const session = await getAuthSession().catch(() => null);
      if (session?.uid !== ownerId || !session.token) {
        throw new Error("A verified Firebase sign-in is required to view your position.");
      }
      return getMyAgreement(target, session.token);
    },
    enabled: Boolean(ownerId && env.apiEnabled && onlineStatus === "online"),
    staleTime: 0,
    retry: false,
  });

  const saveMutation = useMutation({
    mutationFn: async (choice: AgreementChoice) => {
      if (!ownerId || onlineStatus !== "online" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        throw new Error("Connect to the internet before choosing a position.");
      }
      const session = await getAuthSession().catch(() => null);
      if (session?.uid !== ownerId || !session.token) {
        throw new Error("A verified Firebase sign-in is required to vote.");
      }
      return setMyAgreement(target, choice, session.token);
    },
    retry: false,
    onSuccess: (reaction) => {
      queryClient.setQueryData(queryKey, reaction);
      setPendingChoice(null);
      setPendingVerification(false);
    },
    onError: (error, choice) => {
      if (isUncertain(error)) {
        setPendingChoice(choice);
        setPendingVerification(true);
      }
    },
  });

  const removeMutation = useMutation({
    mutationFn: async () => {
      if (!ownerId || onlineStatus !== "online" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        throw new Error("Connect to the internet before removing your position.");
      }
      const session = await getAuthSession().catch(() => null);
      if (session?.uid !== ownerId || !session.token) {
        throw new Error("A verified Firebase sign-in is required to remove your position.");
      }
      return removeMyAgreement(target, session.token);
    },
    retry: false,
    onSuccess: () => {
      queryClient.setQueryData(queryKey, null);
      setPendingChoice(null);
      setPendingVerification(false);
    },
    onError: () => {
      setPendingVerification(true);
    },
  });

  const verifyStatus = useCallback(async () => {
    if (!ownerId) return null;
    const session = await getAuthSession().catch(() => null);
    if (session?.uid !== ownerId || !session.token) return null;
    try {
      const reaction = await getMyAgreement(target, session.token);
      queryClient.setQueryData(queryKey, reaction);
      if (reaction) {
        setPendingVerification(false);
        setPendingChoice(null);
      }
      return reaction;
    } catch {
      return null;
    }
  }, [ownerId, queryClient, queryKey, target]);

  return {
    reaction: ownState.data ?? null,
    isLoading: ownState.isLoading,
    isSaving: saveMutation.isPending,
    isRemoving: removeMutation.isPending,
    error: saveMutation.error ?? removeMutation.error ?? ownState.error ?? null,
    pendingVerification,
    pendingChoice,
    save: saveMutation.mutateAsync,
    remove: removeMutation.mutateAsync,
    verifyStatus,
    isOnline: onlineStatus === "online",
  };
}
