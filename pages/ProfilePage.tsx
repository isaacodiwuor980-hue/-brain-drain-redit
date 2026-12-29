import { useState, useRef, useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowLeft,
  Settings,
  MessageSquare,
  Network,
  Target,
  Activity,
  Star,
  Smile,
  BellOff,
  Calendar,
  AtSign,
  UserPlus,
  Camera,
  Loader2,
} from "lucide-react";
import { useProfile } from "@/hooks/use-profile";
import { useMissions } from "@/hooks/use-missions";
import { useAuth } from "@/components/auth/AuthContext";
import { isGuestUser } from "@/lib/user-data";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { EditProfileModal } from "@/profile/EditProfileModal";
import { ProfileNote } from "@/profile/ProfileNote";
import { TaggedText } from "@/feed/TaggedText";
import { cleanUsernameHandle } from "@/lib/tagging";
import { UserProfile } from "@/lib/types";
import { audienceFor } from "@/lib/profile-patch";
import { safeHref } from "@/lib/safe-href";
import { useMyPosts } from "@/hooks/use-my-posts";

/**
 * Set Status limitations, kept as one literal so the wording cannot drift and so
 * the guard in `pages/profile-status-preview.test.ts` reads the whole sentence on
 * one source line.
 */
const STATUS_LIMITS_COPY =
  "Expiration, visibility and Busy Mode have no storage yet, so they are disabled rather than silently discarded. Only the preview below is produced.";

export function ProfilePage() {
  const { profile, isLoading: profileLoading, updateProfile } = useProfile();
  const { user } = useAuth();
  const localOwnerId = user?.uid ?? user?.id ?? null;
  const myPosts = useMyPosts(localOwnerId);
  const { missions, isLoading: missionsLoading } = useMissions();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [deleteTargetPostId, setDeleteTargetPostId] = useState<string | null>(null);
  const [isDeletingPost, setIsDeletingPost] = useState(false);

  // Task 13: refs for the hidden file inputs (avatar + cover upload).
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const uploadInFlightRef = useRef(false);
  const [uploadingKind, setUploadingKind] = useState<"avatar" | "cover" | null>(null);
  const latestUserIdRef = useRef(user?.uid ?? null);
  useEffect(() => {
    latestUserIdRef.current = user?.uid ?? null;
  }, [user?.uid]);

  // Profile images are uploaded through the authenticated API to Supabase
  // Storage. The Supabase profile record stores the resulting HTTPS URL.
  const handleImageUpload = async (file: File, kind: "avatar" | "cover") => {
    if (uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    setUploadingKind(kind);
    try {
      if (!profile || !user || isGuestUser(user)) {
        throw new Error("Sign in with a permanent account before uploading profile images.");
      }
      const ownerId = user.uid;
      const { uploadProfileImage } = await import("@/lib/supabase-storage");
      const imageUrl = await uploadProfileImage(kind, file);
      if (latestUserIdRef.current !== ownerId) {
        throw new Error(
          "Your account changed during the image upload. The image was not attached to the new account.",
        );
      }
      await updateProfile(kind === "avatar" ? { avatarUrl: imageUrl } : { coverUrl: imageUrl });
      toast({
        title: "Profile image saved",
        description: "The image was uploaded to your account.",
      });
    } catch (error) {
      toast({
        title: "Image not saved",
        description:
          error instanceof Error
            ? error.message
            : "Could not upload your profile image. Please try again.",
        variant: "destructive",
      });
    } finally {
      uploadInFlightRef.current = false;
      setUploadingKind(null);
    }
  };

  const [isBusy, setIsBusy] = useState(false);
  // No stored status exists yet, so the editor starts empty and nothing is
  // rendered on the profile until the owner previews one.
  const [statusEmoji, setStatusEmoji] = useState("🙂");
  const [statusMessage, setStatusMessage] = useState("");

  const canUploadProfileImages = Boolean(profile && user && !isGuestUser(user));
  const isUploadingProfileImage = uploadingKind !== null;

  const search = useSearch();
  const searchParams = new URLSearchParams(search);
  const targetUserId = searchParams.get("userId");
  const isCurrentUser =
    !targetUserId || targetUserId === "me" || Boolean(profile && targetUserId === profile.id);

  // The profile route only has an authenticated self profile. A different
  // query-string user ID is not evidence that a public profile was fetched.

  const handleAction = (actionName: string) => {
    // Route actions to real behavior where possible.
    if (
      actionName === "Follow User" ||
      actionName === "Following List" ||
      actionName === "Followers List"
    ) {
      // People discovery is a real surface now (Discover -> People). Follow
      // writes stay gated by the Following release flags, and the destination
      // explains its own state instead of promising an unavailable follow.
      setLocation("/search?tab=people");
      return;
    }
    if (actionName === "Invite Others") {
      toast({
        title: "Public profile sharing unavailable",
        description:
          "Profile lookup is not enabled for other accounts yet, so this profile cannot be shared as a public page.",
      });
      return;
    }
    if (actionName === "View Activity Details") {
      toast({ title: "Activity details", description: "Full activity timeline is shown below." });
      return;
    }
    if (actionName === "View Mention Post") {
      setLocation("/");
      return;
    }
    // Default: route to the relevant page
    if (actionName === "Edit Profile") {
      setIsEditModalOpen(true);
      return;
    }
    toast({
      title: actionName,
      description: `Opening ${actionName.toLowerCase()}…`,
    });
  };

  // All hooks execute before these guards. Profile data is not fabricated
  // for arbitrary IDs; only the authenticated account's profile is supported.
  if (profileLoading || missionsLoading) {
    return (
      <div className="p-6 text-center text-muted-foreground animate-pulse">Loading profile...</div>
    );
  }
  if (!profile || !isCurrentUser) {
    return (
      <div className="max-w-xl mx-auto p-8 text-center space-y-3" role="status">
        <h1 className="text-xl font-semibold">Profile unavailable</h1>
        <p className="text-sm text-muted-foreground">
          Public profile lookup is not enabled yet. This view does not display sample users or
          invented activity.
        </p>
        <Button variant="outline" onClick={() => setLocation("/")}>
          Return to Home
        </Button>
      </div>
    );
  }

  const currentProfile = profile;
  const activeMissions = missions.filter((mission) => mission.status === "active");

  return (
    <div className="max-w-4xl mx-auto border-x border-border/40 min-h-screen bg-background">
      {/* Sticky Profile Back Navigation */}
      <div className="sticky top-0 z-20 bg-background/80 backdrop-blur-xl border-b border-border/40 h-14 px-4 flex items-center gap-6">
        <button
          type="button"
          aria-label="Go back"
          onClick={() => window.history.back()}
          className="p-2 rounded-full hover:bg-muted/70 text-foreground transition-all shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold text-foreground leading-tight truncate">
            {currentProfile.displayName}
          </h2>
          <span className="text-xs text-muted-foreground font-medium">Your profile</span>
        </div>
      </div>

      {/* Profile Geometric Banner */}
      <div className="h-36 sm:h-48 bg-gradient-to-r from-muted/30 via-accent/30 to-muted/20 relative border-b border-border/40 overflow-hidden shrink-0">
        {/* Task 13: cover image (if set) */}
        {currentProfile.coverUrl && (
          <img
            src={currentProfile.coverUrl}
            alt=""
            className="absolute inset-0 w-full h-full object-cover"
          />
        )}
        <div className="absolute inset-0 opacity-10 bg-[radial-gradient(#000_1px,transparent_1px)] dark:bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px]" />
        {/* Task 13: edit-cover camera icon (current user only) */}
        {isCurrentUser && canUploadProfileImages && (
          <button
            type="button"
            aria-label={uploadingKind === "cover" ? "Uploading cover photo" : "Change cover photo"}
            aria-busy={uploadingKind === "cover"}
            disabled={isUploadingProfileImage}
            onClick={() => coverInputRef.current?.click()}
            className="absolute bottom-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 active:scale-95 transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 backdrop-blur-sm"
          >
            {uploadingKind === "cover" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Camera className="w-4 h-4" />
            )}
          </button>
        )}
        {/* Hidden file input for cover upload */}
        {canUploadProfileImages && (
          <input
            ref={coverInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            disabled={isUploadingProfileImage}
            onChange={(e) => {
              const input = e.currentTarget;
              const selectedFile = input.files?.[0];
              input.value = "";
              if (selectedFile) void handleImageUpload(selectedFile, "cover");
            }}
          />
        )}
      </div>

      {/* Header Info */}
      <div className="px-4 sm:px-6 relative pb-6">
        {/* Floating Avatar & Button Bar Row */}
        <div className="flex justify-between items-end -mt-10 sm:-mt-14 mb-4 relative z-10">
          <div className="relative">
            <Avatar className="w-20 h-20 sm:w-28 sm:h-28 border-4 border-background shadow-xl rounded-full bg-card">
              {currentProfile.avatarUrl ? (
                <AvatarImage
                  src={currentProfile.avatarUrl}
                  alt={currentProfile.displayName}
                  className="object-cover"
                />
              ) : (
                <AvatarFallback className="text-2xl sm:text-4xl bg-primary/10 text-primary font-extrabold">
                  {currentProfile.displayName.substring(0, 2).toUpperCase()}
                </AvatarFallback>
              )}
            </Avatar>
            {/* Task 13: edit-avatar camera icon (current user only) */}
            {isCurrentUser && canUploadProfileImages && (
              <button
                type="button"
                aria-label={
                  uploadingKind === "avatar" ? "Uploading profile picture" : "Change profile picture"
                }
                aria-busy={uploadingKind === "avatar"}
                disabled={isUploadingProfileImage}
                onClick={() => avatarInputRef.current?.click()}
                className="absolute bottom-1 right-1 z-10 w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90 active:scale-95 transition-all cursor-pointer shadow-md ring-2 ring-background disabled:cursor-not-allowed disabled:opacity-60"
              >
                {uploadingKind === "avatar" ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
              </button>
            )}
            {/* Hidden file input for avatar upload */}
            {canUploadProfileImages && (
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                disabled={isUploadingProfileImage}
                onChange={(e) => {
                  const input = e.currentTarget;
                  const selectedFile = input.files?.[0];
                  input.value = "";
                  if (selectedFile) void handleImageUpload(selectedFile, "avatar");
                }}
              />
            )}
            <ProfileNote />
          </div>

          <div className="flex gap-2 shrink-0">
            {isCurrentUser ? (
              <Button
                variant="outline"
                className="font-bold rounded-full h-9 px-4 text-sm border-border hover:bg-muted/50 cursor-pointer"
                onClick={() => setIsEditModalOpen(true)}
              >
                Edit Profile
              </Button>
            ) : (
              <Button
                variant="default"
                className="font-bold rounded-full h-9 px-5 text-sm cursor-pointer"
                onClick={() => handleAction("Follow User")}
              >
                Follow
              </Button>
            )}
          </div>
        </div>
        {/* User Identity Details */}
        <div className="space-y-3.5">
          <div>
            <h1 className="text-2xl font-extrabold flex items-center gap-2 text-foreground tracking-tight leading-tight">
              {currentProfile.displayName}
              {statusMessage && (
                <Badge
                  variant="secondary"
                  className="font-semibold text-xs gap-1 py-0.5 px-2 bg-muted/60 text-muted-foreground border-transparent rounded-full"
                >
                  <span>{statusEmoji}</span> {statusMessage}
                </Badge>
              )}
            </h1>
            <p className="text-sm sm:text-base text-muted-foreground font-medium">
              {currentProfile.username}
            </p>
            {currentProfile.category && (
              <Badge
                variant="outline"
                className="mt-1 text-xs px-2.5 py-0.5 rounded-full font-semibold border-primary/20 text-primary bg-primary/5"
              >
                {currentProfile.category}
              </Badge>
            )}
          </div>

          <p className="text-sm sm:text-[15px] leading-relaxed text-foreground max-w-xl">
            {currentProfile.bio}
          </p>

          {currentProfile.pinnedDetails && (
            <div className="p-3.5 bg-primary/5 rounded-[16px] border border-primary/10 text-sm leading-relaxed max-w-xl">
              <span className="font-bold text-primary block mb-0.5 text-xs uppercase tracking-wider">
                📌 Pinned Notes
              </span>
              <span className="text-foreground">{currentProfile.pinnedDetails}</span>
            </div>
          )}

          {/* Counts come from profiles.follower_count / following_count, kept in
              sync with the UUID-native follow graph by the user_follows trigger. A
              guest profile has no server counts, so say so rather than showing 0. */}
          {isGuestUser(user) ? (
            <p className="text-xs text-muted-foreground pt-1" role="status">
              Follower and following counts are only available for a signed-in account.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground pt-1" role="status">
              {currentProfile.followerCount === 1 ? "1 follower" : `${currentProfile.followerCount} followers`}
              {" · "}
              {currentProfile.followingCount === 1 ? "1 following" : `${currentProfile.followingCount} following`}
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1 items-center">
            {isCurrentUser ? (
              <>
                {/* Status has no server storage yet, so the preview-only editor
                    is offered only to a signed-in account; a guest has nothing
                    that could ever be stored for it. */}
                {!isGuestUser(user) && (
                <Dialog>
                  <DialogTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="font-bold rounded-full gap-2 text-xs h-8 border-border hover:bg-muted/50 cursor-pointer"
                    >
                      <Smile className="w-3.5 h-3.5" /> Set Status
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Set Status</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 pt-4">
                      <div className="flex gap-2">
                        <Input
                          className="w-16 text-center text-xl"
                          value={statusEmoji}
                          onChange={(e) => setStatusEmoji(e.target.value)}
                          maxLength={2}
                        />
                        <Input
                          className="flex-1"
                          placeholder="What's happening?"
                          value={statusMessage}
                          onChange={(e) => setStatusMessage(e.target.value)}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label>Expiration</Label>
                        <Select defaultValue="today" disabled>
                          <SelectTrigger aria-label="Expiration not saved yet">
                            <SelectValue placeholder="Clear status after..." />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="30m">30 minutes</SelectItem>
                            <SelectItem value="1h">1 hour</SelectItem>
                            <SelectItem value="today">Today</SelectItem>
                            <SelectItem value="week">This Week</SelectItem>
                            <SelectItem value="never">Don't Clear</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label>Visibility</Label>
                        <Select defaultValue="everyone" disabled>
                          <SelectTrigger aria-label="Visibility not saved yet">
                            <SelectValue placeholder="Who can see this?" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="everyone">Everyone</SelectItem>
                            <SelectItem value="experts">Brain Experts</SelectItem>
                            <SelectItem value="private">Private</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center justify-between pt-4 border-t">
                        <div className="space-y-0.5">
                          <Label className="flex items-center gap-2">
                            <BellOff className="w-4 h-4" /> Busy Mode
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            When others mention you or request review, they will be informed of
                            limited availability.
                          </p>
                        </div>
                        <Switch
                          checked={isBusy}
                          onCheckedChange={setIsBusy}
                          disabled
                          aria-label="Busy Mode not saved yet"
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">{STATUS_LIMITS_COPY}</p>
                      <Button
                        className="w-full"
                        onClick={() =>
                          toast({
                            title: "Status preview only",
                            description: "This status has not been published or synchronized.",
                          })
                        }
                      >
                        Preview Status
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
                )}
                <Button
                  asChild
                  variant="outline"
                  size="icon"
                  className="rounded-full shrink-0 w-8 h-8 cursor-pointer"
                >
                  <Link href="/settings" aria-label="Settings">
                    <Settings className="w-4 h-4" />
                  </Link>
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="font-semibold rounded-full gap-2 text-xs h-8 cursor-pointer"
                  variant="default"
                  onClick={() => setLocation("/messages")}
                >
                  <MessageSquare className="w-3.5 h-3.5" /> DM
                </Button>
                <Button
                  className="font-semibold rounded-full gap-2 text-xs h-8 cursor-pointer"
                  variant="outline"
                  onClick={() => handleAction("Follow User")}
                >
                  <UserPlus className="w-3.5 h-3.5" /> Follow
                </Button>
              </>
            )}

            <Button
              variant="outline"
              size="icon"
              className="rounded-full shrink-0 w-8 h-8 cursor-pointer"
              onClick={() => handleAction("Invite Others")}
            >
              <UserPlus className="w-4 h-4" />
            </Button>
          </div>
        </div>{" "}
      </div>

      <EditProfileModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        profile={currentProfile as UserProfile}
        onSave={updateProfile}
      />

      {/* Shared browser records have no verified account ownership. */}
      <div className="bg-card border rounded-[16px] p-6 mb-8 shadow-sm">
        <h3 className="font-semibold text-lg flex items-center gap-2">
          <Calendar className="w-4 h-4 text-primary" /> Evolution Activity
        </h3>
        <p role="status" className="text-sm text-muted-foreground mt-3">
          Activity is temporarily unavailable while account ownership and visibility are verified.
          Existing device data has not been deleted.
        </p>
      </div>

      <div className="bg-card border rounded-[16px] p-6 mb-8 shadow-sm" role="status">
        <h3 className="font-semibold text-lg">Contribution record</h3>
        <p className="text-sm text-muted-foreground mt-2">
          Points, levels, streaks, badges and leaderboards are paused until a server-authoritative
          contribution ledger and scoring service are available. Historical device values are
          retained but are not presented as verified reputation.
        </p>
      </div>

      {/* Profile Tabs */}
      <Tabs defaultValue="about" className="w-full">
        <TabsList className="w-full rounded-none border-b border-border/40 bg-background h-14 p-0 overflow-x-auto flex-nowrap scrollbar-none justify-start">
          <TabsTrigger
            value="about"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            About
          </TabsTrigger>
          <TabsTrigger
            value="journey"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Journey
          </TabsTrigger>
          <TabsTrigger
            value="missions"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Pathways
          </TabsTrigger>
          <TabsTrigger
            value="brains"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Brains
          </TabsTrigger>
          {isCurrentUser && (
            <TabsTrigger
              value="posts"
              className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
            >
              Posts
            </TabsTrigger>
          )}
          <TabsTrigger
            value="activity"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Activity
          </TabsTrigger>
          <TabsTrigger
            value="mentions"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Mentions
          </TabsTrigger>
          <TabsTrigger
            value="favorites"
            className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer"
          >
            Favorites
          </TabsTrigger>
        </TabsList>

        <TabsContent value="about" className="p-6 m-0 space-y-8">
          {/* Personal Details */}
          {(currentProfile.personalDetails?.location ||
            currentProfile.personalDetails?.birthday ||
            currentProfile.personalDetails?.gender ||
            (currentProfile.personalDetails?.languages &&
              currentProfile.personalDetails.languages.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Personal Details</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {currentProfile.personalDetails?.location && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Location
                    </span>
                    {currentProfile.personalDetails.location}
                    <AudienceBadge audience={audienceFor(currentProfile, "location")} />
                  </div>
                )}
                {currentProfile.personalDetails?.birthday && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Birthday
                    </span>
                    {currentProfile.personalDetails.birthday}
                    <AudienceBadge audience={audienceFor(currentProfile, "birthday")} />
                  </div>
                )}
                {currentProfile.personalDetails?.gender && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Gender
                    </span>
                    {currentProfile.personalDetails.gender}
                    <AudienceBadge audience={audienceFor(currentProfile, "gender")} />
                  </div>
                )}
                {currentProfile.family?.relationship && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Relationship
                    </span>
                    {currentProfile.family.relationship}
                    <AudienceBadge audience={audienceFor(currentProfile, "relationship")} />
                  </div>
                )}
                {currentProfile.personalDetails?.languages &&
                  currentProfile.personalDetails.languages.length > 0 && (
                    <div>
                      <span className="text-muted-foreground block text-xs uppercase mb-1">
                        Languages
                      </span>
                      {currentProfile.personalDetails.languages.join(", ")}
                    </div>
                  )}
              </div>
            </div>
          )}

          {/* Work */}
          {currentProfile.personalDetails?.work &&
            currentProfile.personalDetails.work.length > 0 && (
              <AboutSection title="Work">
                <ul className="space-y-2 text-sm">
                  {currentProfile.personalDetails.work.map((entry, index) => (
                    <li key={`${entry.title}-${index}`}>
                      <span className="font-medium">{entry.title}</span>
                      {entry.company ? (
                        <span className="text-muted-foreground"> · {entry.company}</span>
                      ) : null}
                      {entry.years ? (
                        <span className="block text-xs text-muted-foreground">{entry.years}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </AboutSection>
            )}

          {/* Education */}
          {currentProfile.personalDetails?.education &&
            currentProfile.personalDetails.education.length > 0 && (
              <AboutSection title="Education">
                <ul className="space-y-2 text-sm">
                  {currentProfile.personalDetails.education.map((entry, index) => (
                    <li key={`${entry.school}-${index}`}>
                      <span className="font-medium">{entry.school}</span>
                      {entry.year ? (
                        <span className="block text-xs text-muted-foreground">{entry.year}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </AboutSection>
            )}

          {/* Hobbies */}
          {((currentProfile.personalDetails?.hobbies?.length ?? 0) > 0 ||
            (currentProfile.tags?.pets?.length ?? 0) > 0 ||
            (currentProfile.tags?.instruments?.length ?? 0) > 0) && (
            <AboutSection title="Hobbies">
              <div className="space-y-3 text-sm">
                <TagList label="Hobbies" values={currentProfile.personalDetails?.hobbies} />
                <TagList label="Pets" values={currentProfile.tags?.pets} />
                <TagList label="Instruments" values={currentProfile.tags?.instruments} />
              </div>
            </AboutSection>
          )}

          {/* Interests */}
          {((currentProfile.personalDetails?.interests &&
            Object.values(currentProfile.personalDetails.interests).some(
              (values) => (values?.length ?? 0) > 0,
            )) ||
            (currentProfile.tags?.movies?.length ?? 0) > 0 ||
            (currentProfile.tags?.sports?.length ?? 0) > 0) && (
            <AboutSection title="Interests">
              <div className="space-y-3 text-sm">
                <TagList label="Music" values={currentProfile.personalDetails?.interests?.music} />
                <TagList
                  label="TV shows"
                  values={currentProfile.personalDetails?.interests?.tvShows}
                />
                <TagList
                  label="Movies"
                  values={
                    currentProfile.personalDetails?.interests?.movies ?? currentProfile.tags?.movies
                  }
                />
                <TagList label="Games" values={currentProfile.personalDetails?.interests?.games} />
                <TagList
                  label="Sports"
                  values={
                    currentProfile.personalDetails?.interests?.sports ?? currentProfile.tags?.sports
                  }
                />
              </div>
            </AboutSection>
          )}

          {/* Travel */}
          {currentProfile.personalDetails?.places &&
            currentProfile.personalDetails.places.length > 0 && (
              <AboutSection title="Travel">
                <div className="flex flex-wrap gap-2">
                  {currentProfile.personalDetails.places.map((place) => (
                    <Badge key={place} variant="secondary">
                      {place}
                    </Badge>
                  ))}
                </div>
              </AboutSection>
            )}

          {/* Contact info */}
          {(currentProfile.personalDetails?.phone ||
            (currentProfile.personalDetails?.socialLinks?.length ?? 0) > 0) && (
            <AboutSection title="Contact info">
              <div className="space-y-2 text-sm">
                {currentProfile.personalDetails?.phone && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground text-xs uppercase">Phone</span>
                    <span>{currentProfile.personalDetails.phone}</span>
                    <Badge variant="outline" className="text-[10px] uppercase">
                      Only me
                    </Badge>
                  </div>
                )}
                {currentProfile.personalDetails?.socialLinks?.map((link) => {
                  const href = safeHref(link);
                  return href ? (
                    <a key={`social-${link}`} href={href} target="_blank" rel="noopener noreferrer" className="block text-primary hover:underline">
                      {link}
                    </a>
                  ) : (
                    <span key={`social-unsafe-${link}`} className="block text-muted-foreground break-all">
                      {link}
                    </span>
                  );
                })}
              </div>
            </AboutSection>
          )}

          {/* Links */}
          {((currentProfile.personalDetails?.websiteLinks &&
            currentProfile.personalDetails.websiteLinks.length > 0) ||
            (currentProfile.personalDetails?.socialLinks &&
              currentProfile.personalDetails.socialLinks.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Links</h3>
              <div className="flex flex-wrap gap-2 text-sm">
                {currentProfile.personalDetails?.websiteLinks?.map((link) => {
                  const href = safeHref(link);
                  return href ? (
                    <a key={`website-${link}`} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                      {link}
                    </a>
                  ) : (
                    <span key={`website-unsafe-${link}`} className="text-muted-foreground break-all">
                      {link}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Family */}
          {(currentProfile.family?.spouse ||
            (currentProfile.family?.parents && currentProfile.family.parents.length > 0) ||
            (currentProfile.family?.children && currentProfile.family.children.length > 0) ||
            (currentProfile.family?.siblings && currentProfile.family.siblings.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Family</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {currentProfile.family?.spouse && (
                  <div>
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Spouse
                    </span>
                    {currentProfile.family.spouse}
                  </div>
                )}
                {currentProfile.family?.parents && currentProfile.family.parents.length > 0 && (
                  <div>
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Parents
                    </span>
                    {currentProfile.family.parents.join(", ")}
                  </div>
                )}
                {currentProfile.family?.children && currentProfile.family.children.length > 0 && (
                  <div>
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Children
                    </span>
                    {currentProfile.family.children.join(", ")}
                  </div>
                )}
                {currentProfile.family?.siblings && currentProfile.family.siblings.length > 0 && (
                  <div>
                    <span className="text-muted-foreground block text-xs uppercase mb-1">
                      Siblings
                    </span>
                    {currentProfile.family.siblings.join(", ")}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tags / Interests */}
          {(currentProfile.tags?.pets ||
            currentProfile.tags?.sports ||
            currentProfile.tags?.movies ||
            currentProfile.tags?.instruments) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Interests & Tags</h3>
              {currentProfile.tags?.pets && currentProfile.tags.pets.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Pets</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.pets.map((tag) => (
                      <Badge key={tag} variant="secondary">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {currentProfile.tags?.sports && currentProfile.tags.sports.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Sports</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.sports.map((tag) => (
                      <Badge key={tag} variant="secondary">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {currentProfile.tags?.movies && currentProfile.tags.movies.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Movies</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.movies.map((tag) => (
                      <Badge key={tag} variant="secondary">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {currentProfile.tags?.instruments && currentProfile.tags.instruments.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">
                    Musical Instruments
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.instruments.map((tag) => (
                      <Badge key={tag} variant="secondary">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!currentProfile.personalDetails && !currentProfile.family && !currentProfile.tags && (
            <div className="text-center py-10 text-muted-foreground">
              <p>
                Nothing here yet.{" "}
                {isCurrentUser && "Edit your profile to add some details about yourself!"}
              </p>
            </div>
          )}
        </TabsContent>

        <TabsContent value="journey" className="p-6 m-0 space-y-6">
          <div className="rounded-xl border border-dashed p-6" role="status">
            <h3 className="font-semibold">Learning history unavailable</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Verified topic-level progress and cross-device learning history are not connected yet.
              Sample percentages and fabricated timelines have been removed.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="missions" className="p-6 m-0 space-y-4">
          <div className="flex justify-between items-center mb-4">
            <h3 className="font-semibold text-lg">Active Pathways</h3>
            <Button asChild variant="link" className="text-primary p-0">
              <Link href="/missions">View All</Link>
            </Button>
          </div>
          {activeMissions.length === 0 ? (
            <div className="text-center p-8 border border-dashed rounded-[16px] text-muted-foreground">
              <Target className="w-8 h-8 mx-auto mb-2 opacity-50" />
              <p>No active pathways.</p>
              <Button asChild variant="outline" className="mt-4">
                <Link href="/missions">Start a Pathway</Link>
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {activeMissions.map((mission) => (
                <div
                  key={mission.id}
                  className="border rounded-[16px] p-4 bg-card hover:bg-accent/5 transition-colors"
                >
                  <div className="flex justify-between items-start mb-2">
                    <div>
                      <h4 className="font-medium">{mission.title}</h4>
                      <Badge variant="secondary" className="mt-1">
                        {mission.category}
                      </Badge>
                    </div>
                    <span className="text-sm font-medium">{mission.progress}%</span>
                  </div>
                  <Progress value={mission.progress} className="h-1.5" />
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="activity" className="p-0 m-0">
          {/* The search box and type filter that used to sit here changed nothing:
              there is no verified activity list behind them. */}
          <div className="p-10 text-center text-muted-foreground border-b" role="status">
            <Activity className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p>Verified activity is unavailable.</p>
            <p className="mt-2 text-sm">
              Historical device-only points and activity values are retained but are not shown as
              verified contributions.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="mentions" className="p-0 m-0">
          <div className="p-12 text-center text-muted-foreground border-b" role="status">
            <AtSign className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Mentions unavailable</h3>
            <p className="max-w-xl mx-auto">
              Mentions are not delivered. Mentions would need a server-side mention index and
              cross-account delivery. Neither
              exists in this build, so this panel shows no names, timestamps or quoted posts rather
              than samples that never happened.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="brains" className="p-0 m-0">
          <div className="p-12 text-center text-muted-foreground border-b">
            <Network className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Brain Repository</h3>
            <p className="mb-4">
              Brains you've created, forked, or contributed to will appear here.
            </p>
            <Button asChild variant="outline">
              <Link href="/library">Go to Library</Link>
            </Button>
          </div>
        </TabsContent>

        {isCurrentUser && (
          <TabsContent value="posts" className="p-6 m-0 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Posts on this device</h3>
              <p className="text-sm text-muted-foreground">
                Posts you created in this browser for the active account. They stay local until shared posting is available.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void myPosts.refresh()} disabled={myPosts.isLoading}>
              Refresh
            </Button>
          </div>
          {myPosts.isLoading ? (
            <p role="status" className="text-sm text-muted-foreground">Loading your on-device posts…</p>
          ) : myPosts.posts.length === 0 ? (
            <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground" role="status">
              No posts on this device yet. Anything you compose while shared posting is paused will appear here.
            </div>
          ) : (
            <div className="space-y-3">
              {myPosts.posts.map((post) => (
                <div key={post.id} className="rounded-[16px] border bg-card p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{new Date(post.createdAt).toLocaleDateString()}</span>
                    {post.communityName ? (
                      post.communityId ? (
                        <button
                          type="button"
                          onClick={() => setLocation(`/circles/${encodeURIComponent(post.communityId!)}`)}
                          className="text-primary hover:underline font-medium"
                        >
                          c/{post.communityName}
                        </button>
                      ) : (
                        <span>c/{post.communityName}</span>
                      )
                    ) : null}
                  </div>
                  {post.title ? (
                    <h4 className="text-sm font-semibold">
                      <TaggedText text={post.title} mentions={post.mentions} />
                    </h4>
                  ) : null}
                  <p className="text-sm text-foreground/90 whitespace-pre-wrap">
                    <TaggedText text={post.content} mentions={post.mentions} />
                  </p>
                  {post.mentions && post.mentions.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span>with</span>
                      {post.mentions.map((person) => {
                        const clean = cleanUsernameHandle(person.username) || person.displayName;
                        const href = person.id
                          ? `/profile?userId=${encodeURIComponent(person.id)}`
                          : `/search?q=${encodeURIComponent(`@${clean}`)}`;
                        return (
                          <button
                            key={person.id || clean}
                            type="button"
                            onClick={() => setLocation(href)}
                            className="text-primary hover:underline font-medium"
                          >
                            {person.displayName || `@${clean}`}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {post.tags && post.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {post.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setLocation(`/search?q=${encodeURIComponent(tag)}`)}
                          className="inline-flex items-center rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-primary hover:underline"
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setDeleteTargetPostId(post.id)}
                  >
                    Delete
                  </Button>
                </div>
              ))}
            </div>
          )}
          <Dialog
            open={deleteTargetPostId !== null}
            onOpenChange={(open) => {
              if (!open && !isDeletingPost) setDeleteTargetPostId(null);
            }}
          >
            <DialogContent className="sm:max-w-[400px]">
              <DialogHeader>
                <DialogTitle>Delete this post?</DialogTitle>
                <DialogDescription>
                  This removes the post from this device. This action cannot be undone.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={isDeletingPost}
                  onClick={() => setDeleteTargetPostId(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={isDeletingPost}
                  onClick={() => {
                    if (!deleteTargetPostId) return;
                    const targetId = deleteTargetPostId;
                    setIsDeletingPost(true);
                    void myPosts
                      .remove(targetId)
                      .then(() => {
                        setDeleteTargetPostId(null);
                        toast({
                          title: "Post deleted",
                          description: "Removed from this device.",
                        });
                      })
                      .catch((error) => {
                        toast({
                          title: "Post not deleted",
                          description: error instanceof Error ? error.message : "Could not delete this post.",
                          variant: "destructive",
                        });
                      })
                      .finally(() => {
                        setIsDeletingPost(false);
                      });
                  }}
                >
                  {isDeletingPost ? "Deleting…" : "Delete post"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          </TabsContent>
        )}

        <TabsContent value="favorites" className="p-0 m-0 bg-background/50">
          {/* This panel used to show an invented saved brain with a fabricated
              star count, node count and "1 Favorite" counter, plus an unstar
              button that only raised a toast. */}
          <div className="p-12 text-center text-muted-foreground border-b" role="status">
            <Star className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Saved items unavailable</h3>
            <p className="max-w-xl mx-auto mb-4">
              Favourites are not a separate list. This product has one save model: posts you save are stored on this device and listed
              under Saved. Nothing here is starred, counted or ranked on the server.
            </p>
            <Button asChild variant="outline">
              <Link href="/saved">Open Saved</Link>
            </Button>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Section wrapper shared by the About tab's profile fields. */
/**
 * Audience chip for an About field. "Only me" is the only non-public value this
 * product stores (there is no friends graph), so this is a label for the owner's
 * own view — it is not a server-side visibility guarantee.
 */
function AudienceBadge({ audience }: { audience: "public" | "only_me" }) {
  if (audience !== "only_me") return null;
  return (
    <Badge variant="outline" className="text-[10px] uppercase">
      Only me
    </Badge>
  );
}

function AboutSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-lg border-b pb-2">{title}</h3>
      {children}
    </div>
  );
}

/** Label + badges row, hidden entirely when the list is empty. */
function TagList({ label, values }: { label: string; values?: string[] }) {
  if (!values || values.length === 0) return null;
  return (
    <div>
      <span className="text-muted-foreground block text-xs uppercase mb-1">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {values.map((value) => (
          <Badge key={value} variant="secondary">
            {value}
          </Badge>
        ))}
      </div>
    </div>
  );
}
