import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext";
import { env } from "@/lib/env";
import { getAuthSession } from "@/lib/auth-token";
import { isGuestUser } from "@/lib/user-data";
import {
  cancelSharedCommunityEvent,
  createSharedCommunityEvent,
  listSharedCommunityEvents,
  setSharedCommunityEventRsvp,
  updateSharedCommunityEvent,
  type SharedCircleEvent,
  type SharedCircleEventInput,
  type SharedCircleRsvpStatus,
} from "@/lib/api/communities";

export function useCircleEvents(communityId: string, sharedCircle: boolean) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuestUser(user);
  const enabled = Boolean(
    sharedCircle &&
    env.apiEnabled &&
    env.features.sharedCommunities &&
    env.features.sharedCircleEvents &&
    ownerId &&
    !guest,
  );
  const queryKey = useMemo(
    () => ["circle-events", communityId, ownerId ?? "public"],
    [communityId, ownerId],
  );

  const authToken = useCallback(async () => {
    if (!ownerId || guest) throw new Error("Sign in with a full account to use Circle Events.");
    const session = await getAuthSession();
    if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
    return session.token;
  }, [ownerId, guest]);

  const { data: events = [], isLoading, error, refetch } = useQuery<SharedCircleEvent[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!enabled) throw new Error("Circle Events are not enabled for this account.");
      return listSharedCommunityEvents(communityId, await authToken(), false, signal);
    },
    enabled,
    staleTime: 15_000,
    refetchInterval: enabled ? 30_000 : false,
  });

  const { mutateAsync: createEvent, isPending: isCreating } = useMutation<
    SharedCircleEvent, Error, SharedCircleEventInput
  >({
    mutationFn: async (input) => {
      if (!enabled) throw new Error("Circle Events are not enabled.");
      return createSharedCommunityEvent(communityId, input, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: updateEvent, isPending: isUpdating } = useMutation<
    void, Error, { eventId: string; input: SharedCircleEventInput }
  >({
    mutationFn: async ({ eventId, input }) => {
      if (!enabled) throw new Error("Circle Events are not enabled.");
      await updateSharedCommunityEvent(communityId, eventId, input, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: cancelEvent, isPending: isCancelling } = useMutation<void, Error, string>({
    mutationFn: async (eventId) => {
      if (!enabled) throw new Error("Circle Events are not enabled.");
      await cancelSharedCommunityEvent(communityId, eventId, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: setRsvp, isPending: isSettingRsvp } = useMutation<
    SharedCircleRsvpStatus,
    Error,
    { eventId: string; status: SharedCircleRsvpStatus }
  >({
    mutationFn: async ({ eventId, status }) => {
      if (!enabled) throw new Error("Circle Events are not enabled.");
      return setSharedCommunityEventRsvp(communityId, eventId, status, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  return {
    events,
    isLoading,
    error,
    isEnabled: enabled,
    isCreating,
    isUpdating,
    isCancelling,
    isSettingRsvp,
    createEvent,
    updateEvent,
    cancelEvent,
    setRsvp,
    refetch,
  };
}
