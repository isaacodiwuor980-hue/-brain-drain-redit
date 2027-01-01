import { Suspense, lazy, useEffect, Component, ErrorInfo, ReactNode, useState } from "react";
import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/lib/theme";
import { AppShell } from "@/components/layout/AppShell";
import { useActivitySignal } from "@/hooks/use-activity-signal";
import { ReportBugModal } from "./ReportBugModal";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { useMissionReminders } from "@/hooks/use-mission-reminders";
import { useRouteAnalytics, useSessionAnalytics } from "@/hooks/use-analytics";
import { AuthProvider } from "@/components/auth/AuthContext";
import { Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import NotFound from "@/pages/not-found";
import { reportError } from "@/lib/error-monitor";
import { safeStorage } from "@/lib/safe-storage";

const QUERY_RETRY_ATTEMPTS = 1;
export const ROUTE_RECOVERY_EVENT = "brain-builder-route-recovery";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      gcTime: 1000 * 60 * 30, // 30 minutes
      refetchOnWindowFocus: false,
      retry: QUERY_RETRY_ATTEMPTS,
    },
  },
});

// All routes are code-split so heavy vendor chunks (d3, charts,
// framer-motion) only load when the user visits the screen that needs them.
const loadHomeFeed = () => import("@/pages/HomeFeed").then(module => ({ default: module.HomeFeed }));
const HomeFeed = lazy(loadHomeFeed);
// Opening on Home: fetch its code now instead of after the app has mounted.
// A failed early fetch is reported when the route itself loads it.
if (typeof window !== "undefined" && window.location.pathname === "/") loadHomeFeed().catch(() => {});
const LibraryPage = lazy(() => import("@/pages/LibraryPage").then(module => ({ default: module.LibraryPage })));
const ProfilePage = lazy(() => import("@/pages/ProfilePage").then(module => ({ default: module.ProfilePage })));
const SearchPage = lazy(() => import("@/pages/SearchPage").then(module => ({ default: module.SearchPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then(module => ({ default: module.SettingsPage })));
const MissionsPage = lazy(() => import("@/pages/MissionsPage").then(module => ({ default: module.MissionsPage })));
const PersonalityTestPage = lazy(() => import("@/pages/PersonalityTestPage"));
const OnboardingFlow = lazy(() => import("@/components/onboarding/OnboardingFlow"));
const MessagesPage = lazy(() => import("@/pages/MessagesPage").then(module => ({ default: module.MessagesPage })));
const NotificationsPage = lazy(() => import("@/pages/NotificationsPage").then(module => ({ default: module.NotificationsPage })));
const CommunityPage = lazy(() => import("@/pages/CommunityPage").then(module => ({ default: module.CommunityPage })));
const CirclePage = lazy(() => import("@/pages/CirclePage"));
const SavedPage = lazy(() => import("@/pages/SavedPage").then(module => ({ default: module.SavedPage })));
// ShareBrainModal is lazy on purpose: unlike the other modals it now renders
// the reasoning tree (the receiver gets a rich preview before forking), which
// would pull graph rendering code into first paint for every visitor — the
// vast majority of whom never open a #share= link.
const ShareBrainModal = lazy(() =>
  import("@/components/ShareBrainModal").then((m) => ({ default: m.ShareBrainModal })),
);
// PHASE 3 — ⌘K palette, code-split so it never touches first paint.
const CommandPalette = lazy(() =>
  import("@/components/ui/command-palette").then((m) => ({ default: m.CommandPalette })),
);

function PageLoader() {
  return (
    // dvh: on mobile the address bar makes 100vh taller than the visible
    // viewport, so the loader could overflow. dvh is used where supported
    // (Chrome 108+/Safari 15.4+), vh stays as the fallback.
    <div className="flex h-[calc(100vh-8rem)] supports-[height:100dvh]:h-[calc(100dvh-8rem)] items-center justify-center">
      <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
    </div>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  toast: (options: { title: string; description: string; variant?: "destructive" | "default" }) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Route Error caught by boundary:", error, errorInfo);
    reportError({
      message: error.message || "Route render error",
      name: error.name,
      stack: error.stack,
      at: Date.now(),
    });

    const now = Date.now();
    let timestamps: number[] = [];
    try {
      const stored = safeStorage.getItem("brain_builder_error_timestamps");
      if (stored) {
        timestamps = JSON.parse(stored);
        if (!Array.isArray(timestamps)) timestamps = [];
      }
    } catch {
      timestamps = [];
    }

    // Check if a second error occurred within 15 seconds of the last error
    const isSecondErrorWithin15Sec = timestamps.length > 0 && (now - timestamps[timestamps.length - 1] <= 15000);

    // Update timestamps: store last 2 error timestamps in localStorage
    timestamps.push(now);
    if (timestamps.length > 2) {
      timestamps = timestamps.slice(-2);
    }
    safeStorage.setItem("brain_builder_error_timestamps", JSON.stringify(timestamps));

    if (isSecondErrorWithin15Sec) {
      // Second error within 15s: this is a persistent/deterministic error.
      // Reset the boundary state and redirect to home feed + open the bug
      // report modal so the user can report it. Do NOT auto-reload — the
      // old code did window.location.reload() here, which caused an
      // infinite reload loop on deterministic errors (the page would
      // reload, hit the same error, reload again, forever).
      safeStorage.setItem("brain_builder_open_bug_modal", "true");
      safeStorage.setItem("brain_builder_error_message", error.message || "Unknown error");
      // The modal manager is already mounted; a storage write alone would not
      // notify it in this tab. Notify both recovery listeners after the flag
      // is durable, and only then claim that recovery is underway.
      if (typeof window !== "undefined") window.dispatchEvent(new Event(ROUTE_RECOVERY_EVENT));

      this.props.toast({
        title: "Persistent Error Encountered",
        description: "Returning to home feed and opening bug report modal.",
        variant: "destructive",
      });
      // Reset the boundary so the route can re-render without the error.
      this.setState({ hasError: false, error: null });
    } else {
      // First error (or > 15s since last): just reset the boundary state
      // so the route re-renders. The RouteErrorFallback will redirect to
      // home feed. Do NOT reload — reloading deterministic errors causes
      // an infinite loop.
      // The state reset happens in render() via RouteErrorFallback's
      // onReset callback, so we just let it proceed.
    }
  }

  public render() {
    if (this.state.hasError) {
      return (
        <RouteErrorFallback 
          onReset={() => this.setState({ hasError: false, error: null })} 
          error={this.state.error}
        />
      );
    }

    return this.props.children;
  }
}

function RouteErrorFallback({ onReset, error }: { onReset: () => void; error: Error | null }) {
  const [location, setLocation] = useLocation();
  const [dismissed, setDismissed] = useState(false);

  // PERMANENT FIX: do NOT auto-redirect to "/". The old code did
  // setLocation("/") on every error, which caused two symptoms:
  //   1. "Blank home page" — if "/" itself errored, the fallback rendered
  //      null + redirected to "/" (already on "/") → blank screen.
  //   2. "Other features returning home" — clicking Topics/Messages/etc
  //      and hitting any render error bounced the user back to "/" with
  //      no explanation, looking like the feature was broken.
  // Instead, render a recoverable error card with explicit user choice.
  // Auto-recovery attempts (location reload) are gated behind a flag the
  // user can click — no more forced redirects.

  if (dismissed) {
    return null;
  }

  const isHome = location === "/" || location === "";

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="rounded-full bg-destructive/10 p-3">
        <Loader2 className="h-6 w-6 animate-spin text-destructive" />
      </div>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">This screen hit a snag</h2>
        <p className="text-sm text-muted-foreground">
          {isHome
            ? "The home feed failed to render. Try reloading — your data is safe in IndexedDB."
            : "This page failed to render. You can go back home or try again."}
        </p>
        {error && (
          <details className="mt-2 text-left text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">Error details</summary>
            <pre className="mt-2 max-w-md overflow-auto whitespace-pre-wrap rounded bg-muted p-2">
              {error.message || "Unknown error"}
            </pre>
          </details>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => {
            // Hard reload: bypasses HTTP cache, fetches fresh HTML.
            window.location.reload();
          }}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
        >
          Reload page
        </button>
        {!isHome && (
          <button
            type="button"
            onClick={() => {
              onReset();
              setDismissed(true);
              setLocation("/");
            }}
            className="rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Go to home
          </button>
        )}
        {isHome && (
          <button
            type="button"
            onClick={() => {
              onReset();
              setDismissed(true);
            }}
            className="rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

export function GlobalBugModalManager() {
  const [isOpen, setIsOpen] = useState(false);
  const [defaultError, setDefaultError] = useState("");

  useEffect(() => {
    // PREVIEW FIX: storage may be BLOCKED in this context (sandboxed preview
    // iframe / Safari ITP). All reads/writes go through safeStorage.
    const openFromStorage = () => {
      const shouldOpen =
        safeStorage.getItem("brain_builder_open_bug_modal") ||
        safeStorage.getSession("brain_builder_open_bug_modal");
      if (shouldOpen !== "true") return;
      const err =
        safeStorage.getItem("brain_builder_error_message") ||
        safeStorage.getSession("brain_builder_error_message") ||
        "Persistent application error";
      setDefaultError(err);
      setIsOpen(true);
      safeStorage.removeItem("brain_builder_open_bug_modal");
      safeStorage.removeItem("brain_builder_error_message");
      safeStorage.removeSession("brain_builder_open_bug_modal");
      safeStorage.removeSession("brain_builder_error_message");
    };
    // Read once for an existing flag, then listen for same-tab recovery events
    // and cross-tab storage changes. The mount-only read previously lost flags
    // written while this manager was already mounted.
    openFromStorage();
    const onRecovery = () => openFromStorage();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === "brain_builder_open_bug_modal") onRecovery();
    };
    window.addEventListener(ROUTE_RECOVERY_EVENT, onRecovery);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(ROUTE_RECOVERY_EVENT, onRecovery);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return (
    <ReportBugModal
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
      defaultError={defaultError}
    />
  );
}

export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  useEffect(() => {
    const recover = () => setLocation("/");
    window.addEventListener(ROUTE_RECOVERY_EVENT, recover);
    return () => window.removeEventListener(ROUTE_RECOVERY_EVENT, recover);
  }, [setLocation]);
  return <ErrorBoundary toast={toast}>{children}</ErrorBoundary>;
}

function LegacyTopicsRedirect() {
  const [location, setLocation] = useLocation();

  useEffect(() => {
    const match = /^\/topics\/([^/?#]+)/.exec(location);
    if (match?.[1]) {
      try {
        const decoded = decodeURIComponent(match[1]).replace(/[-_]+/g, " ").trim();
        if (decoded) {
          safeStorage.setSession("mindspool-legacy-topic-filter", decoded);
        }
      } catch {
        // Ignore storage errors under strict iframe rules.
      }
    }
    setLocation("/community");
  }, [location, setLocation]);

  return null;
}

function Router() {
  const { paletteOpen, setPaletteOpen } = useShortcuts();
  const [, setLocation] = useLocation();
  useMissionReminders();
  useSessionAnalytics();
  useRouteAnalytics();
  useActivitySignal();

  return (
    <AppShell>
      <Suspense fallback={<PageLoader />}>
        <RouteErrorBoundary>
          <Switch>
            <Route path="/" component={HomeFeed} />
            <Route path="/search" component={SearchPage} />
            <Route path="/missions" component={MissionsPage} />
            <Route path="/personality-test" component={PersonalityTestPage} />
            <Route path="/onboarding">
              <OnboardingFlow />
            </Route>
            <Route path="/community" component={CommunityPage} />
            <Route path="/circles/:id" component={CirclePage} />
            <Route path="/saved" component={SavedPage} />
            <Route path="/messages" component={MessagesPage} />
            <Route path="/notifications" component={NotificationsPage} />
            <Route path="/profile" component={ProfilePage} />
            <Route path="/library" component={LibraryPage} />
            {/* Legacy topic bookmarks now land in Circles. Topic IDs remain internal post metadata. */}
            <Route path="/topics"><LegacyTopicsRedirect /></Route>
            <Route path="/topics/:id"><LegacyTopicsRedirect /></Route>
            <Route path="/settings" component={SettingsPage} />
            <Route component={NotFound} />
          </Switch>
        </RouteErrorBoundary>
      </Suspense>

      {/* Command palette — mounted once, outside Suspense so opening it never
          unmounts the current route. */}
      <Suspense fallback={null}>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          onOpenBrain={(brainId) => {
            // Deep-link into the library; Dashboard consumes ?brainId.
            setPaletteOpen(false);
            setLocation(`/library?brainId=${encodeURIComponent(brainId)}`);
          }}
        />
      </Suspense>
    </AppShell>
  );
}

function App() {

  // PREVIEW FIX: Do NOT register a service worker when running inside an
  // Legacy /sw.js cleanup runs once from the external head script.
  // Do not repeat service-worker teardown from React on every app mount.

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="dark" storageKey="brain-builder-theme">
        <TooltipProvider>
          <AuthProvider>
            <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
              <Router />
            </WouterRouter>
            <Suspense fallback={null}>
              <ShareBrainModal />
            </Suspense>
            <GlobalBugModalManager />
            <Toaster />
          </AuthProvider>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
