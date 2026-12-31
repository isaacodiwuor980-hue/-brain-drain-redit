import { useState, useEffect } from "react";
import { useTheme } from "@/lib/theme";
import {
  User,
  Users,
  Shield,
  Paintbrush,
  Database,
  Check,
  ChevronRight,
  ChevronDown,
  Monitor,
  Moon,
  Sun,
  Palette,
  LogOut,
  RefreshCw,
  Terminal,
  Search,
} from "lucide-react";
import { env } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/auth/AuthContext";
import { isGuestUser } from "@/lib/user-data";
import { MatchLocationRow } from "@/components/profile/MatchLocationRow";
import { MatchPreferencesRow } from "@/components/profile/MatchPreferencesRow";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { idb } from "@/lib/db";
import { AdminGateDialog } from "@/components/ui/admin-gate-dialog";
import { refreshLocalData } from "@/lib/data-maintenance";
import { collectLocalExport } from "@/lib/local-data-export";
import { formatLocalDate } from "@/lib/local-date";
import {
  clearLocalAnalytics,
  getLocalAnalyticsControl,
  LOCAL_ANALYTICS_CHANGE,
  setLocalAnalyticsEnabled,
} from "@/lib/local-analytics-control";
import { PeopleYouMayKnow } from "@/feed/PeopleYouMayKnow";
import { FollowingList } from "@/feed/FollowingList";
import { DisplayPreferencesCard } from "@/components/ui/display-preferences-card";
import { MyLabels } from "@/profile/MyLabels";
import { ModerationPanel } from "@/profile/ModerationPanel";
import { BlockedAccountsCard } from "@/profile/BlockedAccountsCard";
import { DiagnosticsCard } from "@/components/ui/diagnostics-card";

interface SavedSettings {
  displayName: string;
  bio: string;
  notifications: boolean;
  isDiscoverable: boolean;
  mutualMatchOptIn: boolean;
}

const DEFAULT_SETTINGS: SavedSettings = {
  displayName: "",
  bio: "",
  notifications: true,
  isDiscoverable: true,
  mutualMatchOptIn: false,
};

export function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const { user, profile, updateProfileData, logOut } = useAuth();
  // Non-authoritative preferences are scoped to this account on this device.
  // Local values never grant or deny access to server-side resources.
  const analyticsOwnerId = user?.uid ?? user?.id ?? null;
  const privacySettingsId = `privacy-settings:${analyticsOwnerId ?? "signed-out"}`;

  const [savedSettings, setSavedSettings] = useState<SavedSettings>(DEFAULT_SETTINGS);

  const [settingsQuery, setSettingsQuery] = useState("");
  const [displayName, setDisplayName] = useState(savedSettings.displayName);
  const [bio, setBio] = useState(savedSettings.bio);
  const [notifications, setNotifications] = useState(savedSettings.notifications);
  const [isDiscoverable, setIsDiscoverable] = useState(DEFAULT_SETTINGS.isDiscoverable);
  const [mutualMatchOptIn, setMutualMatchOptIn] = useState(DEFAULT_SETTINGS.mutualMatchOptIn);
  const canManageDiscoverability = Boolean(
    user && !isGuestUser(user) && typeof profile?.isDiscoverable === "boolean",
  );
  const canManageMutualMatchConsent = Boolean(
    user &&
      !isGuestUser(user) &&
      typeof profile?.mutualMatchOptIn === "boolean" &&
      (env.features.mutualMatch || profile.mutualMatchOptIn),
  );
  const [localActivity, setLocalActivity] = useState<boolean | null>(null);
  const [activityBusy, setActivityBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      void getLocalAnalyticsControl(analyticsOwnerId)
        .then((value) => {
          if (mounted) setLocalActivity(value.enabled);
        })
        .catch(() => {
          if (mounted) setLocalActivity(null);
        });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === LOCAL_ANALYTICS_CHANGE) refresh();
    };
    refresh();
    window.addEventListener(LOCAL_ANALYTICS_CHANGE, refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      mounted = false;
      window.removeEventListener(LOCAL_ANALYTICS_CHANGE, refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, [analyticsOwnerId]);
  const changeLocalActivity = async (enabled: boolean) => {
    setActivityBusy(true);
    try {
      await setLocalAnalyticsEnabled(enabled, analyticsOwnerId);
      setLocalActivity(enabled);
    } catch {
      setLocalActivity(null);
      toast({
        title: "Could not save activity setting",
        description: "Browser storage is unavailable. No change was confirmed.",
        variant: "destructive",
      });
    } finally {
      setActivityBusy(false);
    }
  };
  const clearLocalActivity = async () => {
    if (
      !confirm(
        "Clear saved activity on this browser? This cannot be undone. Cloud records and other devices are not affected.",
      )
    )
      return;
    setActivityBusy(true);
    try {
      await clearLocalAnalytics(analyticsOwnerId);
      toast({
        title: "Local activity cleared",
        description:
          "Only activity stored by this browser was cleared. Cloud records and other devices were not changed.",
      });
    } catch {
      toast({
        title: "Could not clear activity",
        description: "Browser storage is unavailable. No deletion was confirmed.",
        variant: "destructive",
      });
    } finally {
      setActivityBusy(false);
    }
  };
  const [activeSection, setActiveSection] = useState("account");
  // Compress the long-tail settings sections so the page is scannable at a
  // glance. The Account + Appearance sections are essential and stay open by
  // default; Privacy and Advanced are collapsed behind a "Show more" toggle
  // so the user doesn't have to scroll past them to find what they need.
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    privacy: false,
    advanced: false,
    developer: false,
  });
  const toggleSection = (id: string) =>
    setExpandedSections((prev) => ({ ...prev, [id]: !prev[id] }));
  const [isRefreshOpen, setIsRefreshOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Hydrate the form from the signed-in/guest profile and local privacy
  // preferences once they load.
  useEffect(() => {
    let cancelled = false;
    const hydrate = async () => {
      const next: SavedSettings = { ...DEFAULT_SETTINGS };
      if (profile) {
        next.displayName = profile.displayName || user?.displayName || "";
        next.bio = profile.bio || "";
        next.isDiscoverable = profile.isDiscoverable ?? true;
        next.mutualMatchOptIn = profile.mutualMatchOptIn ?? false;
      }
      try {
        const privacy = await idb.getStrict<Partial<SavedSettings>>("settings", privacySettingsId);
        if (privacy) {
          if (typeof privacy.notifications === "boolean")
            next.notifications = privacy.notifications;
        }
      } catch {
        // Best-effort; defaults are fine.
      }
      if (cancelled) return;
      setSavedSettings(next);
      setDisplayName(next.displayName);
      setBio(next.bio);
      setNotifications(next.notifications);
      setIsDiscoverable(next.isDiscoverable);
      setMutualMatchOptIn(next.mutualMatchOptIn);
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [profile, user?.displayName, privacySettingsId]);

  const handleRefreshData = async () => {
    const ownerId = user?.uid ?? user?.id;
    if (!ownerId) {
      toast({
        title: "Sign in first",
        description: "Account-scoped refresh requires an active account.",
        variant: "destructive",
      });
      setIsRefreshOpen(false);
      return;
    }
    setIsRefreshing(true);
    try {
      const removed = await refreshLocalData(ownerId);
      const count = Object.values(removed).reduce((sum, value) => sum + value, 0);
      toast({
        title: "Account data refreshed",
        description: count
          ? `${count} locally owned records were cleared. Other accounts, unowned records and shared settings were preserved. Reloading…`
          : "No locally owned records were found. Other accounts and shared settings were preserved. Reloading…",
      });
      // Reload after a brief beat so the toast is visible and seeding re-runs.
      window.setTimeout(() => {
        window.__isAppDirty = false;
        window.location.reload();
      }, 600);
    } catch (error) {
      console.error("Failed to refresh local data", error);
      setIsRefreshing(false);
      toast({
        title: "Refresh failed",
        description: "Could not refresh local data. Please try again.",
        variant: "destructive",
      });
    }
  };

  const isDirty =
    displayName !== savedSettings.displayName ||
    bio !== savedSettings.bio ||
    notifications !== savedSettings.notifications ||
    isDiscoverable !== savedSettings.isDiscoverable ||
    mutualMatchOptIn !== savedSettings.mutualMatchOptIn;

  useEffect(() => {
    window.__isAppDirty = isDirty;
    return () => {
      window.__isAppDirty = false;
    };
  }, [isDirty]);

  const handleDiscard = () => {
    setDisplayName(savedSettings.displayName);
    setBio(savedSettings.bio);
    setNotifications(savedSettings.notifications);
    setIsDiscoverable(savedSettings.isDiscoverable);
    setMutualMatchOptIn(savedSettings.mutualMatchOptIn);
    toast({
      title: "Changes Discarded",
      description: "Settings reverted to their previously saved state.",
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    const normalizedDisplayName = displayName.trim() || "Builder";
    const next: SavedSettings = {
      displayName: normalizedDisplayName,
      bio,
      notifications,
      isDiscoverable,
      mutualMatchOptIn,
    };
    try {
      // Signed-in profile fields go through AuthContext to the Supabase API;
      // guest profile fields and non-authoritative preferences remain local.
      await updateProfileData({
        displayName: normalizedDisplayName,
        bio,
        ...(canManageDiscoverability ? { isDiscoverable } : {}),
        ...(canManageMutualMatchConsent ? { mutualMatchOptIn } : {}),
      });
      // Preserve legacy fields, including an earlier saved-off activity
      // preference, until the separate activity control is explicitly set.
      // These are authoritative local preferences, not a disposable cache.
      const previous =
        (await idb.getStrict<Record<string, unknown>>("settings", privacySettingsId)) ?? {};
      // Drop the old local-only privacy preference; it never changed server visibility.
      delete previous.privateProfile;
      await idb.putStrict("settings", {
        ...previous,
        id: privacySettingsId,
        notifications,
      });
      setDisplayName(normalizedDisplayName);
      setSavedSettings(next);
      toast({
        title: "Settings saved",
        description: "Your configurations have been updated.",
      });
    } catch (error) {
      console.error("Failed to save settings", error);
      toast({
        title: "Save failed",
        description: "Some changes may not have been saved. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const sections = [
    {
      id: "account",
      title: "Account",
      icon: User,
      description: "Manage your profile, email, and password.",
    },
    {
      id: "discovery",
      title: "Discover people",
      icon: Users,
      description:
        "People suggestions are paused until Circle membership and visibility checks are available.",
    },
    {
      id: "privacy",
      title: "Privacy & Notifications",
      icon: Shield,
      description: "Control who can see your activity and interact with you.",
    },
    {
      id: "appearance",
      title: "Appearance",
      icon: Paintbrush,
      description: "Customize the look and feel of MindSpool.",
    },
    {
      id: "advanced",
      title: "Advanced",
      icon: Database,
      description: "Configure how your brains process and store logic.",
    },
    {
      id: "developer",
      title: "Diagnostics",
      icon: Terminal,
      description: "Inspect read-only build identity, transport mode, and release-gate status.",
    },
  ];

  // Words people type that are not in a section's title or description.
  const sectionKeywords: Record<string, string> = {
    account: "name bio photo avatar sign out logout email password security",
    discovery: "friends follow match mutual search visibility",
    privacy: "notifications push block who can see profile",
    appearance: "theme dark light system dynamic colour motion text size accessibility",
    advanced: "export backup clear data storage delete",
    developer: "version build status diagnostics",
  };
  const searchWords = settingsQuery.trim().toLowerCase();
  const searchResults = searchWords
    ? sections.filter((section) =>
        `${section.title} ${section.description} ${sectionKeywords[section.id] ?? ""}`
          .toLowerCase()
          .includes(searchWords),
      )
    : [];

  const scrollToSection = (id: string) => {
    setActiveSection(id);
    const needsExpand = (id === "privacy" || id === "advanced" || id === "developer") && !expandedSections[id];
    if (needsExpand) {
      setExpandedSections((prev) => ({ ...prev, [id]: true }));
    }
    const doScroll = () => {
      const element = document.getElementById(id);
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };
    if (needsExpand) {
      requestAnimationFrame(doScroll);
    } else {
      doScroll();
    }
  };

  const handleExportAccountData = async () => {
    try {
      const ownerId = user?.uid ?? user?.id;
      if (!ownerId)
        throw new Error(
          "Sign in or continue as a guest before exporting account-owned local data.",
        );
      const data = await collectLocalExport(ownerId);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `mindspool-local-export-${formatLocalDate()}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast({
        title: "Local export ready",
        description:
          "Only records with an explicit owner match were included. Unowned legacy records and cloud data were excluded.",
      });
    } catch (error) {
      toast({
        title: "Local export failed",
        description:
          error instanceof Error
            ? error.message
            : "Browser data could not be read. No export was created.",
        variant: "destructive",
      });
    }
  };

  const handleClearLocalData = async () => {
    const ownerId = user?.uid ?? user?.id;
    if (!ownerId) {
      toast({
        title: "Sign in first",
        description: "Account-scoped clearing requires an active account.",
        variant: "destructive",
      });
      return;
    }
    if (
      !confirm(
        "Clear only locally stored records that are explicitly owned by this account? Other accounts, unowned legacy records, shared browser settings, sign-in state and cloud data will be preserved.",
      )
    )
      return;
    try {
      const removed = await idb.clearOwnedLocalData(ownerId);
      const count = Object.values(removed).reduce((sum, value) => sum + value, 0);
      toast({
        title: "Account-owned local data cleared",
        description: count
          ? count +
            " owned local records were removed. Unowned legacy records and other accounts were preserved."
          : "No explicitly owned local records were found. Unowned legacy records and other accounts were preserved.",
      });
    } catch {
      toast({
        title: "Could not clear account data",
        description:
          "Browser storage could not complete the account-scoped deletion. No cloud data was changed.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 pb-32 md:pb-32">
      <div className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight mb-2">Settings</h1>
        <p className="text-muted-foreground">Manage your account preferences and app settings</p>
        <div className="relative mt-4">
          <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={settingsQuery}
            onChange={(e) => setSettingsQuery(e.target.value)}
            className="h-11 rounded-full bg-muted/40 pl-11"
          />
        </div>
        {searchWords && (
          <ul className="mt-2 overflow-hidden rounded-2xl border border-border/60" aria-label="Matching settings">
            {searchResults.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50"
                  onClick={() => {
                    setSettingsQuery("");
                    scrollToSection(section.id);
                  }}
                >
                  <section.icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="font-medium">{section.title}</span>
                </button>
              </li>
            ))}
            {searchResults.length === 0 && (
              <li className="px-4 py-3 text-sm text-muted-foreground">No settings match that.</li>
            )}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-8">
        {/* Settings Navigation (Desktop) */}
        <aside className="hidden md:block md:col-span-4 lg:col-span-3">
          <nav className="flex flex-col space-y-1 sticky top-6">
            {sections.map((section) => (
              <Button
                key={section.id}
                variant={activeSection === section.id ? "secondary" : "ghost"}
                className="justify-start gap-3 h-12"
                onClick={() => scrollToSection(section.id)}
              >
                <section.icon className="w-5 h-5 text-muted-foreground" />
                {section.title}
              </Button>
            ))}
          </nav>
        </aside>

        {/* Settings Content */}
        <div className="col-span-1 md:col-span-8 lg:col-span-9 space-y-8">
          {/* Account Section Placeholder */}
          <section id="account">
            <div className="mb-4">
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <User className="w-5 h-5 text-primary" /> Account
              </h2>
            </div>
            <Card>
              <CardContent className="p-6">
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="display-name" className="text-sm font-medium">
                        Display Name
                      </Label>
                      <Input
                        id="display-name"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="e.g., Isaac Real"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="bio" className="text-sm font-medium">
                        Bio / Motto
                      </Label>
                      <Textarea
                        id="bio"
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        placeholder="Write a short summary about yourself"
                        className="min-h-[80px]"
                      />
                    </div>
                  </div>
                  <Separator />
                  <div className="flex justify-between items-center">
                    <div>
                      <h3 className="font-medium">Email Address</h3>
                      <p className="text-sm text-muted-foreground">
                        {user?.email || "No email linked"}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() =>
                        toast({
                          title: "Email changes require verification",
                          description:
                            "This feature needs a backend email-verification flow. Contact support to change your email.",
                        })
                      }
                    >
                      Change
                    </Button>
                  </div>
                  <Separator />
                  <div className="flex justify-between items-center">
                    <div>
                      <h3 className="font-medium">Sign Out</h3>
                      <p className="text-sm text-muted-foreground">
                        Log out of your account on this device
                      </p>
                    </div>
                    <Button variant="destructive" onClick={logOut}>
                      <LogOut className="w-4 h-4 mr-2" /> Sign Out
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </section>

          <Separator />

          {/* People discovery lives outside the Home feed. */}
          <section id="discovery">
            <div className="mb-4">
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <Users className="w-5 h-5 text-primary" /> Discover people
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                People suggestions are paused until Circle membership and visibility checks are
                available.
              </p>
            </div>
            <Card>
              <CardContent className="p-4 sm:p-6 space-y-3">
                <PeopleYouMayKnow />
                <FollowingList />
              </CardContent>
            </Card>
          </section>

          <MyLabels />
          <ModerationPanel />
          {env.features.userBlocks && env.apiEnabled && user && <BlockedAccountsCard ownerId={user.uid ?? user.id} />}

          <Separator />

          {/* Appearance Section */}
          <section id="appearance">
            <div className="mb-4">
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <Paintbrush className="w-5 h-5 text-primary" /> Appearance
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                Customize how MindSpool looks on your device.
              </p>
            </div>

            <Card>
              <CardContent className="p-6">
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-medium mb-4">Theme</h3>
                    {/* Two-card segmented control inspired by X / Threads.
                        - "System" follows the OS prefers-color-scheme (dark
                          or light, depending on your device setting).
                        - "System Dynamic" does the same AND adopts the OS
                          accent colour (when available) so the app matches
                          your device's colour palette natively. */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <Button
                        variant="outline"
                        className={`h-auto min-w-0 items-start whitespace-normal py-5 flex flex-col gap-2 relative text-left no-default-hover-elevate no-default-active-elevate ${theme === "system" ? "border-primary bg-primary/5" : ""}`}
                        onClick={() => setTheme("system")}
                        aria-pressed={theme === "system"}
                      >
                        {theme === "system" && (
                          <div className="absolute top-2 right-2 bg-primary text-primary-foreground rounded-full p-0.5">
                            <Check className="w-3 h-3" />
                          </div>
                        )}
                        <div className="flex items-center gap-2 self-start">
                          <Monitor className="w-5 h-5 text-primary" />
                          <span className="font-semibold">System</span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          Dark or light — depending on your device setting. Switches automatically
                          when your OS does.
                        </p>
                        <div className="flex items-center gap-1 mt-1">
                          <Moon className="w-3.5 h-3.5 text-muted-foreground" />
                          <Sun className="w-3.5 h-3.5 text-muted-foreground" />
                        </div>
                      </Button>

                      <Button
                        variant="outline"
                        className={`h-auto min-w-0 items-start whitespace-normal py-5 flex flex-col gap-2 relative text-left no-default-hover-elevate no-default-active-elevate ${theme === "dynamic" ? "border-primary bg-primary/5" : ""}`}
                        onClick={() => setTheme("dynamic")}
                        aria-pressed={theme === "dynamic"}
                      >
                        {theme === "dynamic" && (
                          <div className="absolute top-2 right-2 bg-primary text-primary-foreground rounded-full p-0.5">
                            <Check className="w-3 h-3" />
                          </div>
                        )}
                        <div className="flex items-center gap-2 self-start">
                          <Palette className="w-5 h-5 text-primary" />
                          <span className="font-semibold">System Dynamic</span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          Matches your device colour palette — follows dark/light AND adopts your OS
                          accent colour when available.
                        </p>
                        <div className="flex items-center gap-1 mt-1">
                          <span className="w-3.5 h-3.5 rounded-full bg-primary/40" />
                          <span className="w-3.5 h-3.5 rounded-full bg-chart-1" />
                          <span className="w-3.5 h-3.5 rounded-full bg-chart-2" />
                        </div>
                      </Button>
                    </div>

                    {/* Explicit Light / Dark overrides intentionally removed.
                        The user's OS already controls light/dark via
                        prefers-color-scheme, and "System Dynamic" adopts
                        the OS accent colour on top. Exposing manual light/
                        dark toggles here only created duplicate state and
                        confusion (users would override their OS, then
                        forget they did). The two "System" cards above are
                        the only theme controls now — mono feature, no
                        duplication. */}
                  </div>

                  <DisplayPreferencesCard />
                </div>
              </CardContent>
            </Card>
          </section>

          <Separator />

          {/* Privacy & Notifications — compressed behind Show More by default */}
          <section id="privacy">
            <button
              type="button"
              onClick={() => toggleSection("privacy")}
              className="flex items-center justify-between w-full mb-2 text-left"
              aria-expanded={expandedSections.privacy}
            >
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <Shield className="w-5 h-5 text-primary" /> Privacy &amp; Notifications
              </h2>
              <ChevronDown
                className={`w-5 h-5 text-muted-foreground transition-transform ${expandedSections.privacy ? "rotate-180" : ""}`}
              />
            </button>
            {expandedSections.privacy ? (
              <Card>
                <CardContent className="p-0 divide-y">
                  <div className="p-6 flex items-center justify-between">
                    <div className="space-y-0.5">
                      <h3 className="font-medium">Push Notifications</h3>
                      <p className="text-sm text-muted-foreground">
                        Saved preference only; it does not control push notifications yet.
                      </p>
                    </div>
                    <Switch aria-label="Push Notifications" checked={notifications} onCheckedChange={setNotifications} />
                  </div>

                  <div className="p-6 flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <h3 className="font-medium">Appear in people search and recommendations</h3>
                      <p className="text-sm text-muted-foreground">
                        When off, your account is excluded from public people search and profile
                        suggestions. This does not hide explicitly public posts or Brains, remove
                        existing followers, or change Circle membership.
                      </p>
                      {!canManageDiscoverability && (
                        <p className="text-xs text-muted-foreground">
                          Sign in to a permanent account and load your server profile to change this
                          setting.
                        </p>
                      )}
                    </div>
                    <Switch
                      aria-label="Appear in people search and recommendations"
                      checked={isDiscoverable}
                      disabled={!canManageDiscoverability || isSaving}
                      onCheckedChange={setIsDiscoverable}
                    />
                  </div>

                  <div className="p-6 flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <h3 className="font-medium">Allow mutual matching</h3>
                      <p className="text-sm text-muted-foreground">
                        When enabled, MindSpool may use your offers, needs, communication style from your profile/posts/comments, and activity rhythm to suggest complementary people. It does not analyse private messages. Location is a separate opt-in. Turning this off stops new signal collection and clears stored communication, activity and location signals. This is separate from appearing in public people search above.
                      </p>
                      {!canManageMutualMatchConsent && (
                        <p className="text-xs text-muted-foreground">
                          Sign in to a permanent account and load your server profile to change this setting.
                        </p>
                      )}
                      {!env.features.mutualMatch && (
                        <p className="text-xs text-muted-foreground">
                          Mutual matching is not currently released. No new matching signals are collected; if you previously opted in, you can still turn this off to clear stored signals.
                        </p>
                      )}
                      {env.features.mutualMatch && env.apiEnabled && canManageMutualMatchConsent && profile?.mutualMatchOptIn && user && (
                        <>
                          <MatchLocationRow ownerId={user.uid ?? user.id} />
                          <MatchPreferencesRow ownerId={user.uid ?? user.id} />
                        </>
                      )}
                    </div>
                    <Switch
                      aria-label="Allow mutual matching"
                      checked={mutualMatchOptIn}
                      disabled={!canManageMutualMatchConsent || isSaving}
                      onCheckedChange={setMutualMatchOptIn}
                    />
                  </div>

                  <div className="p-6 space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-1">
                        <h3
                          id="local-activity-label"
                          className="font-medium flex items-center gap-2"
                        >
                          <Shield className="w-4 h-4 text-primary" aria-hidden="true" /> Activity on
                          this browser
                        </h3>
                        <p
                          id="local-activity-description"
                          className="text-sm text-muted-foreground"
                        >
                          When off, this browser stops saving and sending app activity events and
                          stops using saved activity for recommendations. Your Circle memberships
                          and profile interests are not cleared.
                        </p>
                      </div>
                      <Switch
                        aria-labelledby="local-activity-label"
                        aria-describedby="local-activity-description"
                        checked={localActivity === true}
                        disabled={localActivity === null || activityBusy}
                        onCheckedChange={(value) => void changeLocalActivity(value)}
                      />
                    </div>
                    {localActivity === null && (
                      <p role="status" className="text-sm text-muted-foreground">
                        Activity setting unavailable on this browser.
                      </p>
                    )}
                    <p className="text-sm text-muted-foreground">
                      This applies to this browser, including anyone using it. It does not delete
                      activity already sent, control other devices, or stop other analytics
                      services. Previously saved activity is kept until you clear it and can be used
                      again if you turn this on.
                    </p>
                    <Button
                      variant="outline"
                      disabled={activityBusy}
                      onClick={() => void clearLocalActivity()}
                    >
                      Clear saved browser activity
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <p className="text-sm text-muted-foreground italic px-1 py-2 leading-relaxed">
                Manage browser activity and view the limitations of other privacy preferences.{" "}
                <span className="not-italic font-medium text-foreground/70">Tap to expand.</span>
              </p>
            )}
          </section>

          <Separator />

          {/* Advanced — compressed behind Show More by default */}
          <section id="advanced">
            <button
              type="button"
              onClick={() => toggleSection("advanced")}
              className="flex items-center justify-between w-full mb-2 text-left"
              aria-expanded={expandedSections.advanced}
            >
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <Database className="w-5 h-5 text-primary" /> Advanced
              </h2>
              <ChevronDown
                className={`w-5 h-5 text-muted-foreground transition-transform ${expandedSections.advanced ? "rotate-180" : ""}`}
              />
            </button>
            {expandedSections.advanced ? (
              <div className="space-y-2">
                <Button
                  onClick={() => void handleExportAccountData()}
                  variant="outline"
                  className="w-full justify-between h-14 px-6 font-normal"
                >
                  <span>Export selected local data</span>
                  <ChevronRight className="w-5 h-5 text-muted-foreground" />
                </Button>
                <Button
                  onClick={() => setIsRefreshOpen(true)}
                  variant="outline"
                  className="w-full justify-between h-14 px-6 font-normal"
                >
                  <span className="flex items-center gap-2">
                    <RefreshCw className="w-4 h-4" />
                    Refresh Local Data
                  </span>
                  <ChevronRight className="w-5 h-5 text-muted-foreground" />
                </Button>
                <p className="px-1 text-xs text-muted-foreground">
                  The export includes supported local records explicitly owned by the active
                  account. Other accounts, unowned legacy records, cloud data, posts, private
                  settings and unlisted stores are excluded. This is not a complete account export
                  or backup.
                </p>
                <Button
                  onClick={() => void handleClearLocalData()}
                  variant="outline"
                  className="w-full justify-between h-14 px-6 font-normal text-destructive hover:text-destructive hover:bg-destructive/10"
                >
                  <span>Clear local browser data</span>
                  <ChevronRight className="w-5 h-5 text-destructive/50" />
                </Button>
                <p className="px-1 text-xs text-muted-foreground">
                  Clearing local data does not delete your account or cloud data. A complete account
                  deletion process is not yet available here.
                </p>
                <DiagnosticsCard ownerId={user?.uid ?? user?.id ?? null} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground italic px-1 py-2 leading-relaxed">
                Export account-owned local data, refresh local stores, or inspect storage diagnostics.{" "}
                <span className="not-italic font-medium text-foreground/70">Tap to expand.</span>
              </p>
            )}
          </section>

          <Separator />

          {/* Developer & Diagnostics — strictly read-only runtime state */}
          <section id="developer">
            <button
              type="button"
              onClick={() => toggleSection("developer")}
              className="flex items-center justify-between w-full mb-2 text-left"
              aria-expanded={expandedSections.developer}
            >
              <h2 className="text-xl font-semibold flex items-center gap-2">
                <Terminal className="w-5 h-5 text-primary" /> Developer &amp; Diagnostics
              </h2>
              <ChevronDown
                className={`w-5 h-5 text-muted-foreground transition-transform ${expandedSections.developer ? "rotate-180" : ""}`}
              />
            </button>
            {expandedSections.developer ? (
              <Card>
                <CardContent className="p-6 space-y-4">
                  <p className="text-xs text-muted-foreground">
                    Read-only build and release-gate diagnostics. Client feature gates cannot
                    override server-side release authorization.
                  </p>
                  <dl className="divide-y rounded-xl border text-xs">
                    <div className="flex items-center justify-between gap-4 px-3 py-2">
                      <dt className="text-muted-foreground">Build version</dt>
                      <dd className="font-mono font-medium">
                        {typeof document !== "undefined"
                          ? (document.querySelector('meta[name="build-version"]')?.getAttribute("content") || "dev")
                          : "dev"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3 py-2">
                      <dt className="text-muted-foreground">API transport</dt>
                      <dd className="font-medium">
                        {env.apiEnabled ? "Cloud-capable client" : "Local-only offline build"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3 py-2">
                      <dt className="text-muted-foreground">Supabase client config</dt>
                      <dd className="font-medium">
                        {env.supabase.url && env.supabase.publishableKey ? "Configured" : "Not configured"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3 py-2">
                      <dt className="text-muted-foreground">Shared social / Circle gates</dt>
                      <dd className="font-mono">
                        {[
                          env.features.sharedPosts,
                          env.features.sharedComments,
                          env.features.sharedCommunities,
                          env.features.sharedCircleInvitations,
                          env.features.sharedCircleEvents,
                          env.features.sharedCircleModerationQueue,
                          env.features.sharedCircleContent,
                          env.features.sharedCirclePlatform,
                          env.features.tsrgLive,
                        ].some(Boolean)
                          ? "Partially enabled"
                          : "All frozen (false)"}
                      </dd>
                    </div>
                  </dl>
                  <a
                    href="/data-quality"
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    Open public data-quality report <ChevronRight className="w-3.5 h-3.5" />
                  </a>
                </CardContent>
              </Card>
            ) : (
              <p className="text-sm text-muted-foreground italic px-1 py-2 leading-relaxed">
                Inspect read-only build identity, transport mode, and release-gate status.{" "}
                <span className="not-italic font-medium text-foreground/70">Tap to expand.</span>
              </p>
            )}
          </section>
        </div>
      </div>

      {/* Floating Save/Discard Banner */}
      {isDirty && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 bg-card border border-border/50 rounded-[16px] shadow-2xl flex items-center justify-between px-6 py-4 gap-4 w-[calc(100%-2rem)] max-w-lg animate-in fade-in slide-in-from-bottom-5">
          <div className="flex flex-col text-left">
            <span className="text-sm font-semibold">Unsaved settings</span>
            <span className="text-xs text-muted-foreground">
              You have modified your preferences.
            </span>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={handleDiscard} disabled={isSaving}>
              Discard
            </Button>
            <Button
              size="sm"
              onClick={() => void handleSave()}
              disabled={isSaving}
              className="bg-primary text-primary-foreground shadow-lg shadow-primary/20"
            >
              {isSaving ? "Saving…" : "Save Settings"}
            </Button>
          </div>
        </div>
      )}

      <AdminGateDialog
        open={isRefreshOpen}
        onOpenChange={(open) => {
          if (!isRefreshing) setIsRefreshOpen(open);
        }}
        title="Refresh local data"
        description="This clears only local records explicitly owned by the active account. Other accounts on this browser and unowned legacy records are preserved, along with shared settings and cloud data. This cannot be undone."
        confirmLabel="Refresh data & reload"
        busy={isRefreshing}
        onConfirm={handleRefreshData}
      />
    </div>
  );
}
