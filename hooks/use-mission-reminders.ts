import { useCallback, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import type { Mission } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";
import { useVisibleInterval } from "@/hooks/use-visible-interval";

export function useMissionReminders() {
  const { toast } = useToast();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;

  const { data: missions = [] } = useQuery({
    queryKey: ["missions", ownerId ?? "signed-out"],
    queryFn: async () => {
      if (!ownerId) return [];
      const allMissions = await idb.getAllStrict<Mission>("missions");
      return allMissions.filter((mission) => mission.localOwnerId === ownerId);
    },
  });

  const checkReminders = useCallback(async () => {
    if (!ownerId || missions.length === 0) return;
    const now = Date.now();
    const reviewInterval = 4 * 60 * 60 * 1000;
    const active = missions
      .filter((mission) => mission.status === "active")
      .sort((a, b) => {
        const aTarget = a.targetDate ?? Number.MAX_SAFE_INTEGER;
        const bTarget = b.targetDate ?? Number.MAX_SAFE_INTEGER;
        return aTarget - bTarget || b.progress - a.progress;
      });

    for (const mission of active.slice(0, 2)) {
      const key = "mission_notified_" + ownerId + "_" + mission.id;
      let lastNotified: string | null;
      try {
        lastNotified = localStorage.getItem(key);
      } catch {
        lastNotified = null;
      }
      const parsed = lastNotified === null ? Number.NaN : Number(lastNotified);
      const alreadyNotified = Number.isFinite(parsed) && now - parsed <= reviewInterval;
      if (alreadyNotified) continue;

      toast({
        title: "Review period: " + mission.title,
        description: "Your local pathway has an active mission ready for review.",
        duration: 8000,
      });
      try {
        localStorage.setItem(key, String(now));
      } catch {
        // Best-effort throttle; no data is lost if browser storage is blocked.
      }
      void trackEvent("mission_reminder", {
        missionId: mission.id,
        category: mission.category,
        progress: mission.progress,
        hasTargetDate: Boolean(mission.targetDate),
      }).catch(() => undefined);
      break;
    }
  }, [missions, ownerId, toast]);

  useEffect(() => {
    void checkReminders();
  }, [checkReminders]);

  useVisibleInterval(() => void checkReminders(), 10 * 60 * 1000);
}
