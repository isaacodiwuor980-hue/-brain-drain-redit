import { useQuery } from "@tanstack/react-query";
import { RealtimeSession } from "../lib/extension-types";
import { idb } from "../lib/db";
import { useAuth } from "@/components/auth/AuthContext";

export function useActiveSessions() {
  const { user } = useAuth();
  const ownerId = user?.uid ?? null;
  const { data: sessions = [], isLoading } = useQuery({
    queryKey: ["active_realtime_sessions", ownerId],
    enabled: import.meta.env.DEV && ownerId !== null,
    queryFn: async () => {
      if (!import.meta.env.DEV || !ownerId) return [];
      const stored = await idb.getAll<RealtimeSession>("realtime_sessions");
      // Sessions are device-local records. Never show another account's
      // participants or create a demonstration session when storage is empty.
      return stored.filter(
        (session) => session.status === "active" && session.hostUserId === ownerId,
      );
    },
    refetchInterval: 10000, // Refresh every 10s
  });

  return { sessions, isLoading };
}
