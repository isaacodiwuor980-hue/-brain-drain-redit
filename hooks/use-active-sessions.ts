import { useQuery } from "@tanstack/react-query";
import { RealtimeSession } from "../lib/extension-types";
import { idb } from "../lib/db";
import { useAuth } from "@/components/auth/AuthContext";
import { userIdOr } from "@/lib/user-data";

export function useActiveSessions() {
  const { user } = useAuth();
  const ownerId = userIdOr(user);
  const { data: sessions = [], isLoading } = useQuery({
    queryKey: ["active_realtime_sessions", ownerId],
    enabled: import.meta.env.DEV,
    queryFn: async () => {
      if (!import.meta.env.DEV) return [];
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
