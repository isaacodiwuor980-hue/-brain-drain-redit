import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { idb } from "@/lib/db";
import { userIdOr } from "@/lib/user-data";
import { isOwnedLocalBrain } from "@/lib/local-record-policy";
import type { Brain } from "@/lib/types";

/**
 * A small, real preview of the signed-in account's own Brains, read from the
 * device store. The desktop Discover rail uses it so it can show actual titles
 * instead of the invented "Suggested Networks" list it used to hard-code.
 *
 * Deliberately narrow: owner-scoped (no cross-account leakage), sample content
 * excluded, newest first, capped at `limit`. Any storage failure yields an
 * empty list so the rail can render its honest empty state.
 */
export interface DeviceBrainPreview {
  id: string;
  title: string;
  category: string;
}

const DEFAULT_LIMIT = 3;

export function useDeviceBrains(limit: number = DEFAULT_LIMIT) {
  const { user } = useAuth();
  const ownerId = userIdOr(user);

  const { data } = useQuery<DeviceBrainPreview[]>({
    queryKey: ["device-brains", ownerId, limit],
    staleTime: 30_000,
    queryFn: async () => {
      try {
        const stored = await idb.getAllStrict<
          Brain & { __cloudMetadataOnly?: boolean }
        >("brains");
        return stored
          .filter(
            (brain) =>
              isOwnedLocalBrain(brain, ownerId) &&
              brain.isDevelopmentSample !== true,
          )
          .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))
          .slice(0, limit)
          .map((brain) => ({
            id: brain.id,
            title: brain.title,
            category: brain.category,
          }));
      } catch {
        return [];
      }
    },
  });

  return { brains: data ?? [] };
}
