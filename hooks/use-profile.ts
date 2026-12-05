import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { UserProfile, AppSettings } from "@/lib/types";
import { useAuth } from "../auth/AuthContext";

/**
 * The active profile is loaded and saved through the Supabase-backed API by
 * AuthContext. Firebase supplies the verified authentication token only.
 * Browser appearance preferences remain local and owner-scoped; legacy
 * unowned preferences are never assigned to whichever account signs in next.
 */
export function useProfile() {
  const queryClient = useQueryClient();
  const {
    user,
    profile: activeProfile,
    loading: authLoading,
    updateProfileData,
  } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const settingsId = ownerId ? "app-settings:" + ownerId : null;
  const settingsQueryKey = ["settings", ownerId ?? "signed-out"];

  const { data: settings = null, isLoading: settingsLoading } = useQuery({
    queryKey: settingsQueryKey,
    enabled: Boolean(settingsId),
    queryFn: async () => {
      if (!settingsId || !ownerId) return null;
      const appSettings = await idb.getStrict<AppSettings & { id: string }>("settings", settingsId);
      return appSettings?.localOwnerId === ownerId ? appSettings : null;
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: async (profilePatch: Partial<UserProfile>) => {
      if (!user) throw new Error("Sign in or continue as a guest before updating your profile.");
      await updateProfileData(profilePatch);
    },
  });

  const updateSettingsMutation = useMutation({
    mutationFn: async (newSettings: AppSettings) => {
      if (!ownerId || !settingsId) throw new Error("Sign in or continue as a guest before saving settings.");
      const current = await idb.getStrict<AppSettings & { id: string }>("settings", settingsId);
      if (current && current.localOwnerId !== ownerId) {
        throw new Error("Settings are not owned by the active account.");
      }
      await idb.putStrict("settings", {
        ...newSettings,
        id: settingsId,
        localOwnerId: ownerId,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsQueryKey });
    },
  });

  return {
    profile: activeProfile,
    settings,
    isLoading: settingsLoading || authLoading,
    updateProfile: updateProfileMutation.mutateAsync,
    updateSettings: updateSettingsMutation.mutateAsync,
    refreshProfile: () => queryClient.invalidateQueries({ queryKey: settingsQueryKey }),
  };
}
