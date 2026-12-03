import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { idb } from "@/lib/db";
export type { Community } from "@/lib/types";
import type { Community } from "@/lib/types";

const STORE = "communities";
export type JoinStatus = "not_member" | "member" | "pending" | "restricted";

export function useCommunities() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = useMemo(() => [STORE, ownerId ?? "signed-out"], [ownerId]);

  const { data: communities = [], isLoading } = useQuery<Community[]>({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return [];
      const stored = await idb.getAllStrict<Community>(STORE);
      return stored.filter((community) =>
        community.localOwnerId === ownerId &&
        (import.meta.env.DEV || (
          community.isDevelopmentSample !== true &&
          !["c1", "c2", "c3", "c4", "c5"].includes(community.id)
        ))
      );
    },
  });

  const { mutateAsync: addCommunity } = useMutation({
    mutationFn: async (community: Community) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a Circle.");
      const existing = await idb.getStrict<Community>(STORE, community.id);
      if (existing && existing.localOwnerId !== ownerId) {
        throw new Error("Circle ID is already in use.");
      }
      await idb.putStrict(STORE, { ...community, localOwnerId: ownerId, createdBy: ownerId });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: joinCommunity, isPending: isJoining } = useMutation({
    mutationFn: async (communityId: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before joining a Circle.");
      const community = await idb.getStrict<Community>(STORE, communityId);
      if (!community || community.localOwnerId !== ownerId) throw new Error("Circle not found for the active account.");
      if (community.joinStatus === "member" || community.joinStatus === "pending") return;
      const privacy = community.privacy ?? "public";
      if (privacy === "private") throw new Error("This Circle is invite-only.");
      const updated: Community = privacy === "restricted"
        ? { ...community, joinStatus: "pending", joinRequestedAt: Date.now() }
        : { ...community, isJoined: true, joinStatus: "member" };
      await idb.putStrict(STORE, updated);
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: cancelJoinRequest, isPending: isCancelling } = useMutation({
    mutationFn: async (communityId: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a Circle request.");
      const community = await idb.getStrict<Community>(STORE, communityId);
      if (!community || community.localOwnerId !== ownerId || community.joinStatus !== "pending") return;
      await idb.putStrict(STORE, { ...community, joinStatus: "not_member", joinRequestedAt: undefined });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: leaveCommunity, isPending: isLeaving } = useMutation({
    mutationFn: async (communityId: string) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before leaving a Circle.");
      const community = await idb.getStrict<Community>(STORE, communityId);
      if (!community || community.localOwnerId !== ownerId || community.joinStatus !== "member") return;
      await idb.putStrict(STORE, { ...community, isJoined: false, joinStatus: "not_member" });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  // A local record cannot prove steward/moderator authority. Keep approval
  // disabled until the server owns Circle memberships and roles.
  const { mutateAsync: approveJoinRequest } = useMutation({
    mutationFn: async (_communityId: string): Promise<void> => {
      throw new Error("Circle membership approval is temporarily unavailable.");
    },
  });

  const { mutateAsync: setRole, isPending: isSettingRole } = useMutation({
    mutationFn: async (_args: { communityId: string; role: NonNullable<Community["role"]> }) => {
      throw new Error("Circle role changes are temporarily unavailable.");
    },
  });

  const promoteToCurator = (communityId: string) => setRole({ communityId, role: "curator" });
  const demoteToContributor = (communityId: string) => setRole({ communityId, role: "contributor" });
  const makeObserver = (communityId: string) => setRole({ communityId, role: "observer" });
  const transferStewardship = (communityId: string) => setRole({ communityId, role: "steward" });

  const { mutateAsync: updateCharter } = useMutation({
    mutationFn: async (_args: { communityId: string; mission: string; scope: string }) => {
      throw new Error("Circle charter changes are temporarily unavailable.");
    },
  });

  useEffect(() => {
    if (!import.meta.env.DEV || !ownerId) return;
    let cancelled = false;
    const seed = async () => {
      const existing = await idb.getAllStrict<Community>(STORE);
      if (existing.some((community) => community.localOwnerId === ownerId)) return;
      const seedData: Community[] = [
        { id: crypto.randomUUID(), isDevelopmentSample: true, name: "AI Safety", description: "Development sample: AI safety and alignment.", memberCount: 0, active: true, icon: "shield", privacy: "public", joinStatus: "not_member", tags: ["ai", "safety", "alignment"] },
        { id: crypto.randomUUID(), isDevelopmentSample: true, name: "Medical Diagnosis", description: "Development sample: diagnostic reasoning.", memberCount: 0, active: true, icon: "stethoscope", privacy: "restricted", joinStatus: "not_member", tags: ["medical", "health", "diagnosis"] },
        { id: crypto.randomUUID(), isDevelopmentSample: true, name: "Game Dev", description: "Development sample: game logic.", memberCount: 0, active: false, icon: "gamepad", privacy: "public", joinStatus: "not_member", tags: ["gamedev", "logic", "design"] },
        { id: crypto.randomUUID(), isDevelopmentSample: true, name: "Philosophy", description: "Development sample: epistemology and ontology.", memberCount: 0, active: true, icon: "book", privacy: "public", joinStatus: "not_member", tags: ["philosophy", "epistemology"] },
        { id: crypto.randomUUID(), isDevelopmentSample: true, name: "Founders Circle", description: "Development sample: private founder discussion.", memberCount: 0, active: true, icon: "shield", privacy: "private", joinStatus: "not_member", tags: ["startups", "founders"] },
      ];
      if (cancelled) return;
      await idb.putAllStrict(STORE, seedData.map((community) => ({ ...community, localOwnerId: ownerId, createdBy: ownerId })));
      if (!cancelled) void queryClient.invalidateQueries({ queryKey: [STORE, ownerId ?? "signed-out"] });
    };
    void seed().catch(() => {
      // A blocked local store is a storage condition, not an empty Circle list.
    });
    return () => { cancelled = true; };
  }, [queryClient, ownerId]);

  return {
    communities,
    isLoading,
    addCommunity,
    joinCommunity,
    leaveCommunity,
    cancelJoinRequest,
    approveJoinRequest,
    isJoining,
    isLeaving,
    isCancelling,
    setRole,
    promoteToCurator,
    demoteToContributor,
    makeObserver,
    transferStewardship,
    updateCharter,
    isSettingRole,
  };
}
