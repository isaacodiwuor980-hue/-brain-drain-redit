import { useEffect } from "react";
import { useLocation } from "wouter";
import { flushAnalyticsEvents, flushAnalyticsEventsWithBeacon, trackEvent } from "@/lib/analytics";

export function useRouteAnalytics() {
  const [location] = useLocation();

  useEffect(() => {
    void trackEvent("page_view", {
      path: location,
      search: typeof window !== "undefined" ? window.location.search : "",
    });
  }, [location]);
}

export function useSessionAnalytics() {
  useEffect(() => {
    void trackEvent("session_start", {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      referrer: document.referrer || "direct",
    });

    const handleVisibilityChange = () => {
      void trackEvent(document.hidden ? "app_hidden" : "app_visible");
    };

    const handlePageHide = () => {
      // Flush even if the terminal event fails to record — losing the queue
      // on page-hide because one event rejected would be the worse bug
      // (deep-debug 2026-12-18).
      void trackEvent("session_end").catch(() => undefined).then(() => {
        if (!flushAnalyticsEventsWithBeacon()) {
          void flushAnalyticsEvents();
        }
      });
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, []);
}
