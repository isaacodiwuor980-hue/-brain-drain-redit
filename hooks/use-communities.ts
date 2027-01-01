import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext";
import { idb } from "@/lib/db";
import { env } from "@/lib/env";
import { getAuthSession } from "@/lib/auth-token";
import { isGuestUser } from "@/lib/user-data";
import type { Community } from "@/lib/types";
import {
  normaliseCircleTags,
  validateCircleDetails,
  validateCirclePrivacy,
  type EditableCirclePrivacy,
} from "@/lib/circle-admin";
import {
  approveSharedCommunityMember, createSharedCommunity, isSharedCommunitiesFeatureDisabled,
  joinSharedCommunity, leaveSharedCommunity, listSharedCommunities, listSharedCommunityMembers,
  updateSharedCommunitySettings,
  setSharedCommunityRole, transferSharedCommunityStewardship, updateSharedCommunityCharter,
  listSharedCommunityAdmins, bootstrapSharedCommunityOwner, assignSharedCommunityAdmin,
  revokeSharedCommunityAdmin, transferSharedCommunityOwner,
  declineSharedCommunityMember, removeSharedCommunityMember, banSharedCommunityMember, unbanSharedCommunityMember,
  listSharedCommunityBans, listSharedCommunityModerationAudit,
  createSharedCommunityInvitation, listSharedCommunityInvitations, revokeSharedCommunityInvitation,
  previewSharedCommunityInvitation, acceptSharedCommunityInvitation,
  type SharedCircleAdminRoster, type SharedCircleAdminInput, type SharedCircleMember,
  type CircleModerationReason, type CircleBanDurationDays,
  type SharedCircleBan, type SharedCircleModerationEvent,
  type SharedCircleInvitation, type CreatedSharedCircleInvitation, type SharedCircleInvitationPreview,
} from "@/lib/api/communities";

const STORE = "communities";
export type JoinStatus = "not_member" | "member" | "pending" | "restricted";

export function useCommunities() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const guest = isGuestUser(user);
  const wantsShared = Boolean(env.apiEnabled && env.features.sharedCommunities && user && !guest);
  const queryKey = useMemo(() => [STORE, ownerId ?? "public"], [ownerId]);
  const [disabledForAccount, setDisabledForAccount] = useState<string | null>(null);
  const sharedDisabled = Boolean(ownerId && disabledForAccount === ownerId);
  const sharedMode = wantsShared && !sharedDisabled;

  const authToken = useCallback(async () => {
    if (!ownerId || guest) throw new Error("Sign in with a full account before changing a shared Circle.");
    const session = await getAuthSession();
    if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
    return session.token;
  }, [ownerId, guest]);

  const fetchMembers = useCallback(async (communityId: string): Promise<SharedCircleMember[]> => {
    if (!sharedMode) throw new Error("Circle member directory is temporarily unavailable.");
    return listSharedCommunityMembers(communityId, await authToken());
  }, [sharedMode, authToken]);

  const fetchAdmins = useCallback(async (communityId: string): Promise<SharedCircleAdminRoster> => {
    if (!sharedMode) throw new Error("Circle administration is temporarily unavailable.");
    return listSharedCommunityAdmins(communityId, await authToken());
  }, [sharedMode, authToken]);

  const bootstrapOwner = useCallback(async (communityId: string): Promise<void> => {
    if (!sharedMode) throw new Error("Circle administration is temporarily unavailable.");
    await bootstrapSharedCommunityOwner(communityId, await authToken());
  }, [sharedMode, authToken]);

  const assignAdmin = useCallback(async (communityId: string, input: SharedCircleAdminInput): Promise<void> => {
    if (!sharedMode) throw new Error("Circle administration is temporarily unavailable.");
    await assignSharedCommunityAdmin(communityId, input, await authToken());
  }, [sharedMode, authToken]);

  const revokeAdmin = useCallback(async (communityId: string, memberUsername: string): Promise<void> => {
    if (!sharedMode) throw new Error("Circle administration is temporarily unavailable.");
    await revokeSharedCommunityAdmin(communityId, memberUsername, await authToken());
  }, [sharedMode, authToken]);

  const transferOwner = useCallback(async (communityId: string, memberUsername: string): Promise<void> => {
    if (!sharedMode) throw new Error("Circle administration is temporarily unavailable.");
    await transferSharedCommunityOwner(communityId, memberUsername, await authToken());
  }, [sharedMode, authToken]);


  async function loadLocal(): Promise<Community[]> {
    if (!ownerId) return [];
    const stored = await idb.getAllStrict<Community>(STORE);
    return stored.filter((community) =>
      community.localOwnerId === ownerId &&
      (import.meta.env.DEV || (
        community.isDevelopmentSample !== true &&
        !["c1", "c2", "c3", "c4", "c5"].includes(community.id)
      ))
    );
  }

  const { data: communities = [], isLoading, error } = useQuery<Community[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      if (sharedMode) {
        try {
          const session = await getAuthSession();
          if (!session?.token || session.uid !== ownerId) throw new Error("Your sign-in changed. Sign in again.");
          return await listSharedCommunities(session.token, signal);
        } catch (caught) {
          if (!isSharedCommunitiesFeatureDisabled(caught)) throw caught;
          setDisabledForAccount(ownerId!);
        }
      }
      return loadLocal();
    },
    enabled: Boolean(ownerId),
    staleTime: 15_000,
    refetchInterval: sharedMode ? 30_000 : false,
  });

  const { mutateAsync: addCommunity } = useMutation<Community, Error, Community>({
    mutationFn: async (community) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a Circle.");
      if (sharedMode) {
        if (community.privacy === "private" && !env.features.sharedCircleInvitations) throw new Error("Invite-only Circles are not enabled for shared communities.");
        return createSharedCommunity(community, await authToken());
      }
      const existing = await idb.getStrict<Community>(STORE, community.id);
      if (existing && existing.localOwnerId !== ownerId) throw new Error("Circle ID is already in use.");
      const local = { ...community, localOwnerId: ownerId, createdBy: ownerId };
      await idb.putStrict(STORE, local);
      return local;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: joinCommunity, isPending: isJoining } = useMutation<void, Error, string>({
    mutationFn: async (communityId) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before joining a Circle.");
      if (sharedMode) {
        await joinSharedCommunity(communityId, await authToken());
        return;
      }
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

  const { mutateAsync: cancelJoinRequest, isPending: isCancelling } = useMutation<void, Error, string>({
    mutationFn: async (communityId) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a Circle request.");
      if (sharedMode) {
        await leaveSharedCommunity(communityId, await authToken());
        return;
      }
      const community = await idb.getStrict<Community>(STORE, communityId);
      if (!community || community.localOwnerId !== ownerId || community.joinStatus !== "pending") return;
      await idb.putStrict(STORE, { ...community, joinStatus: "not_member", joinRequestedAt: undefined });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: leaveCommunity, isPending: isLeaving } = useMutation<void, Error, string>({
    mutationFn: async (communityId) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before leaving a Circle.");
      if (sharedMode) {
        await leaveSharedCommunity(communityId, await authToken());
        return;
      }
      const community = await idb.getStrict<Community>(STORE, communityId);
      if (!community || community.localOwnerId !== ownerId || community.joinStatus !== "member") return;
      await idb.putStrict(STORE, { ...community, isJoined: false, joinStatus: "not_member" });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const { mutateAsync: approveMember } = useMutation<void, Error, { communityId: string; memberId: string }>({
    mutationFn: async ({ communityId, memberId }) => {
      if (!sharedMode) throw new Error("Circle membership approval is temporarily unavailable.");
      await approveSharedCommunityMember(communityId, memberId, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const approveJoinRequest = (communityId: string, memberUsername?: string) => {
    if (!memberUsername) return Promise.reject(new Error("Choose a pending member before approving the request."));
    return approveMember({ communityId, memberId: memberUsername });
  };

  const fetchBans = useCallback(async (communityId: string): Promise<SharedCircleBan[]> => {
    if (!sharedMode) throw new Error("Circle moderation is temporarily unavailable.");
    return listSharedCommunityBans(communityId, await authToken());
  }, [sharedMode, authToken]);

  const fetchModerationAudit = useCallback(async (communityId: string): Promise<SharedCircleModerationEvent[]> => {
    if (!sharedMode) throw new Error("Circle moderation history is temporarily unavailable.");
    return listSharedCommunityModerationAudit(communityId, await authToken());
  }, [sharedMode, authToken]);

  const fetchInvitations = useCallback(async (communityId: string): Promise<SharedCircleInvitation[]> => {
    if (!sharedMode) return [];
    return listSharedCommunityInvitations(communityId, await authToken());
  }, [sharedMode, authToken]);

  const { mutateAsync: createInvitation } = useMutation<CreatedSharedCircleInvitation, Error, {
    communityId: string;
    targetUsername?: string | null;
    maxUses: number;
    expiresInDays: number;
    requestId: string;
  }>({
    mutationFn: async ({ communityId, targetUsername, maxUses, expiresInDays, requestId }) => {
      if (!sharedMode) throw new Error("Invitations are available only for shared Circles.");
      return createSharedCommunityInvitation(
        communityId,
        { targetUsername, maxUses, expiresInDays },
        await authToken(),
        requestId,
      );
    },
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["circle-invitations", variables.communityId] });
    },
  });

  const { mutateAsync: revokeInvitation } = useMutation<void, Error, {
    communityId: string; invitationId: string; requestId: string;
  }>({
    mutationFn: async ({ communityId, invitationId, requestId }) => {
      if (!sharedMode) throw new Error("Invitations are available only for shared Circles.");
      await revokeSharedCommunityInvitation(communityId, invitationId, await authToken(), requestId);
    },
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["circle-invitations", variables.communityId] });
    },
  });

  const previewInvitation = useCallback(async (communityId: string, invitationToken: string): Promise<SharedCircleInvitationPreview> => {
    if (!sharedMode) throw new Error("Shared Circle invitations are unavailable in local-only mode.");
    return previewSharedCommunityInvitation(communityId, invitationToken);
  }, [sharedMode]);

  const { mutateAsync: acceptInvitation } = useMutation<
    { joinStatus: "member"; alreadyMember: boolean },
    Error,
    { communityId: string; invitationToken: string; requestId: string }
  >({
    mutationFn: async ({ communityId, invitationToken, requestId }) => {
      if (!sharedMode) throw new Error("Shared Circle invitations are unavailable in local-only mode.");
      return acceptSharedCommunityInvitation(communityId, invitationToken, await authToken(), requestId);
    },
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ["circle-members", variables.communityId] });
    },
  });

  const { mutateAsync: declineMemberMutation } = useMutation<void, Error, { communityId: string; username: string }>({
    mutationFn: async ({ communityId, username }) => {
      if (!sharedMode) throw new Error("Circle membership moderation is temporarily unavailable.");
      await declineSharedCommunityMember(communityId, username, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const declineMemberRequest = (communityId: string, username?: string) => {
    if (!username) return Promise.reject(new Error("Choose a pending member before declining the request."));
    return declineMemberMutation({ communityId, username });
  };

  const { mutateAsync: removeMemberMutation } = useMutation<void, Error, {
    communityId: string; username: string; reasonCode: CircleModerationReason;
  }>({
    mutationFn: async ({ communityId, username, reasonCode }) => {
      if (!sharedMode) throw new Error("Circle member moderation is temporarily unavailable.");
      await removeSharedCommunityMember(communityId, username, reasonCode, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const removeMember = (communityId: string, username: string, reasonCode: CircleModerationReason = "other") =>
    removeMemberMutation({ communityId, username, reasonCode });

  const { mutateAsync: banMemberMutation } = useMutation<void, Error, {
    communityId: string; username: string; reasonCode: CircleModerationReason; durationDays: CircleBanDurationDays;
  }>({
    mutationFn: async ({ communityId, username, reasonCode, durationDays }) => {
      if (!sharedMode) throw new Error("Circle member moderation is temporarily unavailable.");
      await banSharedCommunityMember(communityId, username, reasonCode, durationDays, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const banMember = (
    communityId: string,
    username: string,
    reasonCode: CircleModerationReason = "other",
    durationDays: CircleBanDurationDays = 7,
  ) => banMemberMutation({ communityId, username, reasonCode, durationDays });

  const { mutateAsync: unbanMemberMutation } = useMutation<void, Error, { communityId: string; username: string }>({
    mutationFn: async ({ communityId, username }) => {
      if (!sharedMode) throw new Error("Circle member moderation is temporarily unavailable.");
      await unbanSharedCommunityMember(communityId, username, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const unbanMember = (communityId: string, username: string) =>
    unbanMemberMutation({ communityId, username });

  const { mutateAsync: changeMemberRole, isPending: isSettingRole } = useMutation<void, Error, {
    communityId: string; memberId: string; role: "curator" | "contributor" | "observer";
  }>({
    mutationFn: async ({ communityId, memberId, role }) => {
      if (!sharedMode) throw new Error("Circle role changes are temporarily unavailable.");
      await setSharedCommunityRole(communityId, memberId, role, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const setRole = (args: { communityId: string; role: "curator" | "contributor" | "observer"; memberId?: string }) => {
    if (!args.memberId) return Promise.reject(new Error("Select a Circle member before changing their role."));
    return changeMemberRole({ communityId: args.communityId, memberId: args.memberId, role: args.role });
  };

  const promoteToCurator = (communityId: string, memberUsername?: string) =>
    setRole({ communityId, memberId: memberUsername, role: "curator" });
  const demoteToContributor = (communityId: string, memberUsername?: string) =>
    setRole({ communityId, memberId: memberUsername, role: "contributor" });
  const makeObserver = (communityId: string, memberUsername?: string) =>
    setRole({ communityId, memberId: memberUsername, role: "observer" });

  const { mutateAsync: transferMemberStewardship } = useMutation<void, Error, { communityId: string; memberId: string }>({
    mutationFn: async ({ communityId, memberId }) => {
      if (!sharedMode) throw new Error("Stewardship transfer is temporarily unavailable.");
      await transferSharedCommunityStewardship(communityId, memberId, await authToken());
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  const transferStewardship = (communityId: string, memberUsername?: string) => {
    if (!sharedMode) return Promise.reject(new Error("Stewardship transfer is temporarily unavailable."));
    if (!memberUsername) return Promise.reject(new Error("Select an active member to receive stewardship."));
    return transferMemberStewardship({ communityId, memberId: memberUsername });
  };

  const { mutateAsync: updateCharter } = useMutation<void, Error, { communityId: string; mission: string; scope: string }>({
    mutationFn: async ({ communityId, mission, scope }) => {
      if (sharedMode) {
        await updateSharedCommunityCharter(communityId, { mission, scope }, await authToken());
        return;
      }
      if (!ownerId) throw new Error("Sign in before changing a local Circle charter.");
      const circle = await idb.getStrict<Community>(STORE, communityId);
      if (!circle || circle.localOwnerId !== ownerId || circle.createdBy !== ownerId) {
        throw new Error("Circle not found or charter update temporarily unavailable for this account.");
      }
      await idb.putStrict(STORE, {
        ...circle,
        charter: { mission, scope },
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  /**
   * Rename / re-describe a Circle. Shared Circles go through
   * `PATCH /api/communities/:id/settings`, which re-checks stewardship server-side
   * (proposal: supabase/proposals/circle_admin_v1.sql); local Circles are written
   * to this account's IndexedDB record.
   */
  const { mutateAsync: updateCircleDetails } = useMutation<void, Error, {
    communityId: string; name: string; description: string;
  }>({
    mutationFn: async ({ communityId, name, description }) => {
      const issues = validateCircleDetails({ name, description });
      if (issues.length > 0) throw new Error(issues[0]);
      if (sharedMode) {
        await updateSharedCommunitySettings(
          communityId,
          { name: name.trim(), description: description.trim() },
          await authToken(),
        );
        return;
      }
      if (!ownerId) throw new Error("Sign in before changing a local Circle.");
      const circle = await idb.getStrict<Community>(STORE, communityId);
      if (!circle || circle.localOwnerId !== ownerId) throw new Error("Circle not found for the active account.");
      if (circle.createdBy !== ownerId) throw new Error("Only the Circle steward can change these details.");
      await idb.putStrict(STORE, {
        ...circle,
        name: name.trim(),
        description: description.trim(),
      });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  /** Curated tags (max 2), same two paths as details. */
  const { mutateAsync: updateCircleTags } = useMutation<void, Error, {
    communityId: string; tags: string[];
  }>({
    mutationFn: async ({ communityId, tags }) => {
      const next = normaliseCircleTags(tags);
      if (next.length !== tags.length) {
        throw new Error("Choose tags from the curated list — unknown tags are not accepted.");
      }
      if (sharedMode) {
        await updateSharedCommunitySettings(communityId, { tags: next }, await authToken());
        return;
      }
      if (!ownerId) throw new Error("Sign in before changing local Circle tags.");
      const circle = await idb.getStrict<Community>(STORE, communityId);
      if (!circle || circle.localOwnerId !== ownerId) throw new Error("Circle not found for the active account.");
      if (circle.createdBy !== ownerId) throw new Error("Only the Circle steward can change tags.");
      await idb.putStrict(STORE, { ...circle, tags: next.length > 0 ? next : undefined });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  /**
   * Who can join. Shared invite-only privacy remains behind the invitation
   * client flag; the API and database independently enforce their release gates.
   */
  const { mutateAsync: updateCirclePrivacy } = useMutation<void, Error, {
    communityId: string; privacy: EditableCirclePrivacy;
  }>({
    mutationFn: async ({ communityId, privacy }) => {
      const issues = validateCirclePrivacy(privacy, sharedMode ? env.features.sharedCircleInvitations : true);
      if (issues.length > 0) throw new Error(issues[0]);
      if (sharedMode) {
        await updateSharedCommunitySettings(communityId, { privacy }, await authToken());
        return;
      }
      if (!ownerId) throw new Error("Sign in before changing who can join a local Circle.");
      const circle = await idb.getStrict<Community>(STORE, communityId);
      if (!circle || circle.localOwnerId !== ownerId) throw new Error("Circle not found for the active account.");
      if (circle.createdBy !== ownerId) throw new Error("Only the Circle steward can change who can join.");
      await idb.putStrict(STORE, { ...circle, privacy, visibility: undefined });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  useEffect(() => {
    if (!import.meta.env.DEV || !ownerId || sharedMode) return;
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
      if (!cancelled) void queryClient.invalidateQueries({ queryKey });
    };
    void seed().catch(() => undefined);
    return () => { cancelled = true; };
  }, [queryClient, ownerId, sharedMode, queryKey]);

  /** Cover photos of device-only Circles. Shared Circles have no file store yet. */
  const { mutateAsync: updateCircleCover } = useMutation<void, Error, { communityId: string; coverImage: string }>({
    mutationFn: async ({ communityId, coverImage }) => {
      if (sharedMode) throw new Error("Cover photos of shared Circles can't be changed yet.");
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a cover photo.");
      const circle = await idb.getStrict<Community>(STORE, communityId);
      if (!circle || circle.localOwnerId !== ownerId) throw new Error("Circle not found for the active account.");
      if (circle.createdBy !== ownerId) throw new Error("Only the Circle steward can change the cover photo.");
      await idb.putStrict(STORE, { ...circle, coverImage });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  return {
    communities,
    isLoading,
    error,
    fetchMembers,
    fetchAdmins,
    fetchBans,
    fetchModerationAudit,
    fetchInvitations,
    createInvitation,
    revokeInvitation,
    previewInvitation,
    acceptInvitation,
    declineMemberRequest,
    removeMember,
    banMember,
    unbanMember,
    bootstrapOwner,
    assignAdmin,
    revokeAdmin,
    transferOwner,
    isShared: sharedMode,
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
    updateCircleDetails,
    updateCircleTags,
    updateCirclePrivacy,
    updateCircleCover,
    isSettingRole,
  };
}
