import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { idb } from "@/lib/db";
import type { CircleCheckIn, LibraryEntry } from "@/lib/types";

/**
 * Circle participation data, shared by the Circles list (global check-in) and the
 * Circle page (per-Circle check-ins and the Library).
 *
 * Both hooks are local-first: they read and write IndexedDB under the current
 * owner. They never claim server persistence.
 */

export function useCheckins() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["checkins", ownerId ?? "signed-out"];
  const { data: checkins = [] } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return [];
      const stored = await idb.getAllStrict<CircleCheckIn>("checkins");
      return stored.filter((checkin) => checkin.localOwnerId === ownerId);
    },
  });

  const { mutateAsync: addCheckin } = useMutation({
    mutationFn: async (checkin: CircleCheckIn) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a check-in.");
      const existing = await idb.getStrict<CircleCheckIn>("checkins", checkin.id);
      if (existing && existing.localOwnerId !== ownerId)
        throw new Error("Check-in ID is already in use.");
      await idb.putStrict("checkins", { ...checkin, localOwnerId: ownerId });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  return { checkins, addCheckin };
}

/**
 * Room migration (Phase 7): Library entries for a Room. Loads all entries for the
 * given roomId via the library_entries index and exposes a mutate to add a new
 * synthesis entry (curated by a Curator / signed by a Steward).
 */
// Local Room entries have no verified account, audience or role binding.
export const ROOM_LIBRARY_ENABLED = false;

export function useRoomLibrary(roomId: string | undefined) {
  const queryClient = useQueryClient();
  const { data: entries = [] } = useQuery<LibraryEntry[]>({
    queryKey: ["library_entries", roomId],
    enabled: ROOM_LIBRARY_ENABLED && !!roomId,
    queryFn: () => idb.getAllByIndex<LibraryEntry>("library_entries", "roomId", roomId as string),
  });

  const { mutateAsync: addLibraryEntry } = useMutation({
    mutationFn: async (entry: LibraryEntry) => {
      if (!ROOM_LIBRARY_ENABLED)
        throw new Error("Circle library is paused pending access verification.");
      await idb.put("library_entries", entry);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["library_entries", roomId] });
    },
  });

  return { entries, addLibraryEntry };
}
