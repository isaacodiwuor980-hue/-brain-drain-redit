import { useEffect } from "react";
import { useAuth } from "@/components/auth/AuthContext";
import { isGuestUser } from "@/lib/user-data";
import { env } from "@/lib/env";
import { recordActivityHour } from "@/lib/match-signals";

/** Records active hours while the app is in view, for opted-in accounts only. */
export function useActivitySignal() {
  const { user, profile } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const active = Boolean(
    env.apiEnabled && env.features.mutualMatch && ownerId && !isGuestUser(user) && profile?.mutualMatchOptIn,
  );

  useEffect(() => {
    if (!active || !ownerId) return;
    const record = () => {
      if (document.visibilityState === "visible") void recordActivityHour(ownerId);
    };
    record();
    document.addEventListener("visibilitychange", record);
    const timer = window.setInterval(record, 10 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", record);
      window.clearInterval(timer);
    };
  }, [active, ownerId]);
}
