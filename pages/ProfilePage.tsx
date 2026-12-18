import { useState, useRef, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeft, Settings, MessageSquare, Network, Target, Activity, Brain, Star, Smile, BellOff, Calendar, Filter, Search, AtSign, QrCode, Link as LinkIcon, ExternalLink, UserPlus, Share2, Camera } from "lucide-react";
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
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { EditProfileModal } from "@/profile/EditProfileModal";
import { ProfileNote } from "@/profile/ProfileNote";
import { UserProfile } from "@/lib/types";
import { audienceFor } from "@/lib/profile-patch";
import { useMyPosts } from "@/hooks/use-my-posts";
import { safeHref } from "@/lib/safe-href";

export function ProfilePage() {
  const { profile, isLoading: profileLoading, updateProfile } = useProfile();
  const { user } = useAuth();
  // F2: a composed post saved locally (shared posting is gated) is only
  // reachable through this owner-scoped IndexedDB reader.
  // Match the owner id `addPost` stamps on a local post exactly.
  const localOwnerId = user?.uid ?? user?.id ?? null;
  const myPosts = useMyPosts(localOwnerId);
  const { missions, isLoading: missionsLoading } = useMissions();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

  // Task 13: refs for the hidden file inputs (avatar + cover upload).
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const latestUserIdRef = useRef(user?.uid ?? null);
  useEffect(() => {
    latestUserIdRef.current = user?.uid ?? null;
  }, [user?.uid]);

  // Profile images are uploaded through the authenticated API to Supabase
  // Storage. The Supabase profile record stores the resulting HTTPS URL.
  const handleImageUpload = async (file: File, kind: "avatar" | "cover") => {
    try {
      if (!profile || !user || isGuestUser(user)) {
        throw new Error("Sign in with a permanent account before uploading profile images.");
      }
      const ownerId = user.uid;
      const { uploadProfileImage } = await import("@/lib/supabase-storage");
      const imageUrl = await uploadProfileImage(kind, file);
      if (latestUserIdRef.current !== ownerId) {
        throw new Error("Your account changed during the image upload. The image was not attached to the new account.");
      }
      await updateProfile(kind === "avatar" ? { avatarUrl: imageUrl } : { coverUrl: imageUrl });
      toast({ title: "Profile image saved", description: "The image was uploaded to your account." });
    } catch (error) {
      toast({
        title: "Image not saved",
        description: error instanceof Error ? error.message : "Could not upload your profile image. Please try again.",
        variant: "destructive",
      });
    }
  };

  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [statusEmoji, setStatusEmoji] = useState("😎");
  const [statusMessage, setStatusMessage] = useState("Building things");
  const [activitySearch, setActivitySearch] = useState("");

  const searchParams = new URLSearchParams(window.location.search);
  const targetUserId = searchParams.get("userId");
  const isCurrentUser = !targetUserId || targetUserId === "me" || Boolean(profile && targetUserId === profile.id);

  // The profile route only has an authenticated self profile. A different
  // query-string user ID is not evidence that a public profile was fetched.


  const handleAction = (actionName: string) => {
    // Route actions to real behavior where possible.
    if (actionName === "Follow User" || actionName === "Following List" || actionName === "Followers List") {
      // Following writes are still gated, but people discovery IS available:
      // the People tab in Discover queries the discoverability-filtered
      // directory. Send users there instead of a dead-end toast about a
      // "backend user system" that does not describe the current app.
      toast({
        title: "People discovery",
        description: actionName === "Follow User"
          ? "Other accounts are not viewable here yet. Find people in Discover; the Follow action stays paused until its release gates open."
          : "Open Discover → People to search accounts that opted into people search.",
      });
      setLocation("/search?tab=people");
      return;
    }
    if (actionName === "Invite Others") {
      toast({
        title: "Public profile sharing unavailable",
        description: "Profile lookup is not enabled for other accounts yet, so this profile cannot be shared as a public page.",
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
    return <div className="p-6 text-center text-muted-foreground animate-pulse">Loading profile...</div>;
  }
  if (!profile || !isCurrentUser) {
    return (
      <div className="max-w-xl mx-auto p-8 text-center space-y-3" role="status">
        <h1 className="text-xl font-semibold">Profile unavailable</h1>
        <p className="text-sm text-muted-foreground">
          Public profile lookup is not enabled yet. This view does not display sample users or invented activity.
        </p>
        <Button variant="outline" onClick={() => setLocation("/")}>Return to Home</Button>
      </div>
    );
  }

  const currentProfile = profile;
  const activeMissions = missions.filter((mission) => mission.status === "active");

  const handleShare = async () => {
    toast({
      title: "Public profile sharing unavailable",
      description: "This app build does not yet provide public profile lookup for other users.",
    });
  };

  const handleExternalShare = handleShare;

  return (
    <div className="max-w-4xl mx-auto border-x border-border/40 min-h-screen bg-background">
      {/* Sticky Profile Back Navigation */}
      <div className="sticky top-0 z-20 bg-background/80 backdrop-blur-xl border-b border-border/40 h-14 px-4 flex items-center gap-6">
        <button 
          onClick={() => window.history.back()}
          className="p-2 rounded-full hover:bg-muted/70 text-foreground transition-all shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold text-foreground leading-tight truncate">{currentProfile.displayName}</h2>
          <span className="text-xs text-muted-foreground font-medium">Your profile</span>
        </div>
      </div>

      {/* Profile Geometric Banner */}
      <div className="h-36 sm:h-48 bg-gradient-to-r from-muted/30 via-accent/30 to-muted/20 relative border-b border-border/40 overflow-hidden shrink-0">
        {/* Task 13: cover image (if set) */}
        {currentProfile.coverUrl && (
          <img src={currentProfile.coverUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
        )}
        <div className="absolute inset-0 opacity-10 bg-[radial-gradient(#000_1px,transparent_1px)] dark:bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px]" />
        {/* Task 13: edit-cover camera icon (current user only) */}
        {isCurrentUser && (
          <button
            type="button"
            aria-label="Change cover photo"
            onClick={() => coverInputRef.current?.click()}
            className="absolute bottom-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 active:scale-95 transition-all cursor-pointer backdrop-blur-sm"
          >
            <Camera className="w-4 h-4" />
          </button>
        )}
        {/* Hidden file input for cover upload */}
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void handleImageUpload(f, "cover"); }}
        />
      </div>

      {/* Header Info */}
      <div className="px-4 sm:px-6 relative pb-6">
        {/* Floating Avatar & Button Bar Row */}
        <div className="flex justify-between items-end -mt-10 sm:-mt-14 mb-4 relative z-10">
          <div className="relative">
            <Avatar className="w-20 h-20 sm:w-28 sm:h-28 border-4 border-background shadow-xl rounded-full bg-card">
              {currentProfile.avatarUrl ? (
                <AvatarImage src={currentProfile.avatarUrl} alt={currentProfile.displayName} className="object-cover" />
              ) : (
                <AvatarFallback className="text-2xl sm:text-4xl bg-primary/10 text-primary font-extrabold">
                  {currentProfile.displayName.substring(0, 2).toUpperCase()}
                </AvatarFallback>
              )}
            </Avatar>
            {/* Task 13: edit-avatar camera icon (current user only) */}
            {isCurrentUser && (
              <button
                type="button"
                aria-label="Change profile picture"
                onClick={() => avatarInputRef.current?.click()}
                className="absolute bottom-1 right-1 z-10 w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90 active:scale-95 transition-all cursor-pointer shadow-md ring-2 ring-background"
              >
                <Camera className="w-4 h-4" />
              </button>
            )}
            {/* Hidden file input for avatar upload */}
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void handleImageUpload(f, "avatar"); }}
            />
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
                <Badge variant="secondary" className="font-semibold text-xs gap-1 py-0.5 px-2 bg-muted/60 text-muted-foreground border-transparent rounded-full">
                  <span>{statusEmoji}</span> {statusMessage}
                </Badge>
              )}
            </h1>
            <p className="text-sm sm:text-base text-muted-foreground font-medium">{currentProfile.username}</p>
            {currentProfile.category && (
              <Badge variant="outline" className="mt-1 text-xs px-2.5 py-0.5 rounded-full font-semibold border-primary/20 text-primary bg-primary/5">{currentProfile.category}</Badge>
            )}
          </div>

          <p className="text-sm sm:text-[15px] leading-relaxed text-foreground max-w-xl">{currentProfile.bio}</p>
          
          {currentProfile.pinnedDetails && (
            <div className="p-3.5 bg-primary/5 rounded-[16px] border border-primary/10 text-sm leading-relaxed max-w-xl">
              <span className="font-bold text-primary block mb-0.5 text-xs uppercase tracking-wider">📌 Pinned Notes</span>
              <span className="text-foreground">{currentProfile.pinnedDetails}</span>
            </div>
          )}

          {/* Counts come from profiles.follower_count / following_count, which
              the user_follows trigger keeps in sync with the UUID-native graph
              (20261217090000_user_follows_count_sync_v1). A guest profile has no
              server counts, so say so instead of showing a fabricated 0. */}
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
                <Dialog>
                  <DialogTrigger asChild>
                    <Button variant="outline" size="sm" className="font-bold rounded-full gap-2 text-xs h-8 border-border hover:bg-muted/50 cursor-pointer">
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
                          onChange={e => setStatusEmoji(e.target.value)}
                          maxLength={2}
                        />
                        <Input 
                          className="flex-1" 
                          placeholder="What's happening?" 
                          value={statusMessage}
                          onChange={e => setStatusMessage(e.target.value)}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label>Expiration</Label>
                        <Select defaultValue="today" disabled>
                          <SelectTrigger aria-label="Expiration not saved yet"><SelectValue placeholder="Clear status after..." /></SelectTrigger>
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
                          <SelectTrigger aria-label="Visibility not saved yet"><SelectValue placeholder="Who can see this?" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="everyone">Everyone</SelectItem>
                            <SelectItem value="experts">Brain Experts</SelectItem>
                            <SelectItem value="private">Private</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center justify-between pt-4 border-t">
                        <div className="space-y-0.5">
                          <Label className="flex items-center gap-2"><BellOff className="w-4 h-4" /> Busy Mode</Label>
                          <p className="text-xs text-muted-foreground">When others mention you or request review, they will be informed of limited availability.</p>
                        </div>
                        <Switch checked={isBusy} onCheckedChange={setIsBusy} disabled aria-label="Busy Mode not saved yet" />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Expiration, visibility and Busy Mode have no storage yet, so they are disabled rather than
                        silently discarded. Only the preview below is produced.
                      </p>
                      <Button className="w-full" onClick={() => toast({ title: "Status preview only", description: "This status has not been published or synchronized." })}>Preview Status</Button>
                    </div>
                  </DialogContent>
                </Dialog>
                <Link href="/settings">
                  <Button variant="outline" size="icon" aria-label="Profile settings" className="rounded-full shrink-0 w-8 h-8 cursor-pointer">
                    <Settings className="w-4 h-4" aria-hidden="true" />
                  </Button>
                </Link>
              </>
            ) : (
              <>
                <Button className="font-semibold rounded-full gap-2 text-xs h-8 cursor-pointer" variant="default" onClick={() => setLocation("/messages")}>
                  <MessageSquare className="w-3.5 h-3.5" /> DM
                </Button>
                <Button className="font-semibold rounded-full gap-2 text-xs h-8 cursor-pointer" variant="outline" onClick={() => handleAction("Follow User")}>
                  <UserPlus className="w-3.5 h-3.5" /> Follow
                </Button>
              </>
            )}

            <Button className="font-semibold rounded-full gap-2 text-xs h-8 cursor-pointer" variant="outline" onClick={() => setIsShareModalOpen(true)}>
              <Share2 className="w-3.5 h-3.5" /> Share Profile
            </Button>
            <Button variant="outline" size="icon" aria-label="Invite others" className="rounded-full shrink-0 w-8 h-8 cursor-pointer" onClick={() => handleAction("Invite Others")}>
              <UserPlus className="w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        </div>  </div>

        <EditProfileModal 
          isOpen={isEditModalOpen} 
          onClose={() => setIsEditModalOpen(false)} 
          profile={currentProfile as UserProfile}
          onSave={updateProfile}
        />

        <Dialog open={isShareModalOpen} onOpenChange={setIsShareModalOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Share Profile</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col items-center justify-center space-y-6 pt-4">
              <div className="bg-white p-4 rounded-[16px] border-4 border-muted">
                <QrCode className="w-48 h-48 text-black" />
              </div>
              <p className="text-sm text-muted-foreground text-center">Scan QR code to view profile</p>
              
              <div className="w-full relative py-2">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-background px-2 text-muted-foreground">Or share via</span>
                </div>
              </div>

              <div className="flex gap-4 justify-center w-full">
                <Button variant="outline" size="icon" aria-label="Copy profile link" className="rounded-full w-12 h-12" onClick={() => void handleShare()}>
                  <LinkIcon className="w-5 h-5" aria-hidden="true" />
                </Button>
                <Button variant="outline" size="icon" aria-label="Share profile" className="rounded-full w-12 h-12" onClick={() => void handleExternalShare()}>
                  <ExternalLink className="w-5 h-5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Shared browser records have no verified account ownership. */}
        <div className="bg-card border rounded-[16px] p-6 mb-8 shadow-sm">
          <h3 className="font-semibold text-lg flex items-center gap-2"><Calendar className="w-4 h-4 text-primary" /> Evolution Activity</h3>
          <p role="status" className="text-sm text-muted-foreground mt-3">Activity is temporarily unavailable while account ownership and visibility are verified. Existing device data has not been deleted.</p>
        </div>

        <div className="bg-card border rounded-[16px] p-6 mb-8 shadow-sm" role="status">
          <h3 className="font-semibold text-lg">Contribution record</h3>
          <p className="text-sm text-muted-foreground mt-2">
            Points, levels, streaks, badges and leaderboards are paused until a server-authoritative contribution ledger and scoring service are available. Historical device values are retained but are not presented as verified reputation.
          </p>
        </div>
 
      {/* Profile Tabs */}
      <Tabs defaultValue="about" className="w-full">
        <TabsList className="w-full rounded-none border-b border-border/40 bg-background h-14 p-0 overflow-x-auto flex-nowrap scrollbar-none justify-start">
          <TabsTrigger value="about" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            About
          </TabsTrigger>
          <TabsTrigger value="journey" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Journey
          </TabsTrigger>
          <TabsTrigger value="missions" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Pathways
          </TabsTrigger>
          <TabsTrigger value="brains" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Brains
          </TabsTrigger>
          <TabsTrigger value="posts" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Posts
          </TabsTrigger>
          <TabsTrigger value="activity" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Activity
          </TabsTrigger>
          <TabsTrigger value="mentions" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Mentions
          </TabsTrigger>
          <TabsTrigger value="favorites" className="h-full rounded-none data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-extrabold data-[state=active]:border-b-[3px] data-[state=active]:border-primary px-5 text-[14px] sm:text-[15px] font-semibold text-muted-foreground hover:bg-muted/10 transition-all cursor-pointer">
            Favorites
          </TabsTrigger>
        </TabsList>
        
        <TabsContent value="about" className="p-6 m-0 space-y-8">
          {/* Personal Details */}
          {(currentProfile.personalDetails?.location || currentProfile.personalDetails?.birthday || currentProfile.personalDetails?.gender || (currentProfile.personalDetails?.languages && currentProfile.personalDetails.languages.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Personal Details</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {currentProfile.personalDetails?.location && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">Location</span>
                    {currentProfile.personalDetails.location}
                    <AudienceBadge audience={audienceFor(currentProfile, "location")} />
                  </div>
                )}
                {currentProfile.personalDetails?.birthday && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">Birthday</span>
                    {currentProfile.personalDetails.birthday}
                    <AudienceBadge audience={audienceFor(currentProfile, "birthday")} />
                  </div>
                )}
                {currentProfile.personalDetails?.gender && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">Gender</span>
                    {currentProfile.personalDetails.gender}
                    <AudienceBadge audience={audienceFor(currentProfile, "gender")} />
                  </div>
                )}
                {currentProfile.family?.relationship && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground block text-xs uppercase mb-1">Relationship</span>
                    {currentProfile.family.relationship}
                    <AudienceBadge audience={audienceFor(currentProfile, "relationship")} />
                  </div>
                )}
                {currentProfile.personalDetails?.languages && currentProfile.personalDetails.languages.length > 0 && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Languages</span>{currentProfile.personalDetails.languages.join(", ")}</div>
                )}
              </div>
            </div>
          )}

          {/* Work */}
          {currentProfile.personalDetails?.work && currentProfile.personalDetails.work.length > 0 && (
            <AboutSection title="Work">
              <ul className="space-y-2 text-sm">
                {currentProfile.personalDetails.work.map((entry, index) => (
                  <li key={`${entry.title}-${index}`}>
                    <span className="font-medium">{entry.title}</span>
                    {entry.company ? <span className="text-muted-foreground"> · {entry.company}</span> : null}
                    {entry.years ? <span className="block text-xs text-muted-foreground">{entry.years}</span> : null}
                  </li>
                ))}
              </ul>
            </AboutSection>
          )}

          {/* Education */}
          {currentProfile.personalDetails?.education && currentProfile.personalDetails.education.length > 0 && (
            <AboutSection title="Education">
              <ul className="space-y-2 text-sm">
                {currentProfile.personalDetails.education.map((entry, index) => (
                  <li key={`${entry.school}-${index}`}>
                    <span className="font-medium">{entry.school}</span>
                    {entry.year ? <span className="block text-xs text-muted-foreground">{entry.year}</span> : null}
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
            Object.values(currentProfile.personalDetails.interests).some((values) => (values?.length ?? 0) > 0)) ||
            (currentProfile.tags?.movies?.length ?? 0) > 0 ||
            (currentProfile.tags?.sports?.length ?? 0) > 0) && (
            <AboutSection title="Interests">
              <div className="space-y-3 text-sm">
                <TagList label="Music" values={currentProfile.personalDetails?.interests?.music} />
                <TagList label="TV shows" values={currentProfile.personalDetails?.interests?.tvShows} />
                <TagList label="Movies" values={currentProfile.personalDetails?.interests?.movies ?? currentProfile.tags?.movies} />
                <TagList label="Games" values={currentProfile.personalDetails?.interests?.games} />
                <TagList label="Sports" values={currentProfile.personalDetails?.interests?.sports ?? currentProfile.tags?.sports} />
              </div>
            </AboutSection>
          )}

          {/* Travel */}
          {currentProfile.personalDetails?.places && currentProfile.personalDetails.places.length > 0 && (
            <AboutSection title="Travel">
              <div className="flex flex-wrap gap-2">
                {currentProfile.personalDetails.places.map((place) => (
                  <Badge key={place} variant="secondary">{place}</Badge>
                ))}
              </div>
            </AboutSection>
          )}

          {/* Contact info */}
          {(currentProfile.personalDetails?.phone || (currentProfile.personalDetails?.socialLinks?.length ?? 0) > 0) && (
            <AboutSection title="Contact info">
              <div className="space-y-2 text-sm">
                {currentProfile.personalDetails?.phone && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground text-xs uppercase">Phone</span>
                    <span>{currentProfile.personalDetails.phone}</span>
                    <Badge variant="outline" className="text-[10px] uppercase">Only me</Badge>
                  </div>
                )}
                {currentProfile.personalDetails?.socialLinks?.map((link) => {
                  // F8: never render a stored link as a live href unless it
                  // resolves to http(s). A pre-existing `javascript:` row is
                  // shown as plain text instead of becoming a clickable script.
                  const href = safeHref(link);
                  const linkKey = `social-${link}`;
                  return href ? (
                    <a key={linkKey} href={href} target="_blank" rel="noopener noreferrer" className="block text-primary hover:underline">
                      {link}
                    </a>
                  ) : (
                    <span key={linkKey} className="block text-muted-foreground break-all">
                      {link}
                    </span>
                  );
                })}
              </div>
            </AboutSection>
          )}

          {/* Links */}
          {((currentProfile.personalDetails?.websiteLinks && currentProfile.personalDetails.websiteLinks.length > 0) || (currentProfile.personalDetails?.socialLinks && currentProfile.personalDetails.socialLinks.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Links</h3>
              <div className="flex flex-wrap gap-2 text-sm">
                {currentProfile.personalDetails?.websiteLinks?.map((link) => {
                  const href = safeHref(link);
                  const linkKey = `website-${link}`;
                  return href ? (
                    <a key={linkKey} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{link}</a>
                  ) : (
                    <span key={linkKey} className="text-muted-foreground break-all">{link}</span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Family */}
          {(currentProfile.family?.spouse || (currentProfile.family?.parents && currentProfile.family.parents.length > 0) || (currentProfile.family?.children && currentProfile.family.children.length > 0) || (currentProfile.family?.siblings && currentProfile.family.siblings.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Family</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {currentProfile.family?.spouse && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Spouse</span>{currentProfile.family.spouse}</div>
                )}
                {currentProfile.family?.parents && currentProfile.family.parents.length > 0 && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Parents</span>{currentProfile.family.parents.join(", ")}</div>
                )}
                {currentProfile.family?.children && currentProfile.family.children.length > 0 && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Children</span>{currentProfile.family.children.join(", ")}</div>
                )}
                {currentProfile.family?.siblings && currentProfile.family.siblings.length > 0 && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Siblings</span>{currentProfile.family.siblings.join(", ")}</div>
                )}
              </div>
            </div>
          )}

          {/* Tags / Interests */}
          {(currentProfile.tags?.pets || currentProfile.tags?.sports || currentProfile.tags?.movies || currentProfile.tags?.instruments) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Interests & Tags</h3>
              {currentProfile.tags?.pets && currentProfile.tags.pets.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Pets</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.pets.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}
                  </div>
                </div>
              )}
              {currentProfile.tags?.sports && currentProfile.tags.sports.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Sports</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.sports.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}
                  </div>
                </div>
              )}
              {currentProfile.tags?.movies && currentProfile.tags.movies.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Movies</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.movies.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}
                  </div>
                </div>
              )}
              {currentProfile.tags?.instruments && currentProfile.tags.instruments.length > 0 && (
                <div className="mb-3">
                  <span className="text-muted-foreground block text-xs uppercase mb-2">Musical Instruments</span>
                  <div className="flex flex-wrap gap-2">
                    {currentProfile.tags.instruments.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}
                  </div>
                </div>
              )}
            </div>
          )}
          
          {(!currentProfile.personalDetails && !currentProfile.family && !currentProfile.tags) && (
            <div className="text-center py-10 text-muted-foreground">
              <p>Nothing here yet. {isCurrentUser && "Edit your profile to add some details about yourself!"}</p>
            </div>
          )}
        </TabsContent>

        <TabsContent value="journey" className="p-6 m-0 space-y-6">
          <div className="rounded-xl border border-dashed p-6" role="status">
            <h3 className="font-semibold">Learning history unavailable</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Verified topic-level progress and cross-device learning history are not connected yet. Sample percentages and fabricated timelines have been removed.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="missions" className="p-6 m-0 space-y-4">
          <div className="flex justify-between items-center mb-4">
            <h3 className="font-semibold text-lg">Active Pathways</h3>
            <Link href="/missions">
              <Button variant="link" className="text-primary p-0">View All</Button>
            </Link>
          </div>
          {activeMissions.length === 0 ? (
            <div className="text-center p-8 border border-dashed rounded-[16px] text-muted-foreground">
              <Target className="w-8 h-8 mx-auto mb-2 opacity-50" />
              <p>No active pathways.</p>
              <Link href="/missions">
                <Button variant="outline" className="mt-4">Start a Pathway</Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              {activeMissions.map(mission => (
                <div key={mission.id} className="border rounded-[16px] p-4 bg-card hover:bg-accent/5 transition-colors">
                  <div className="flex justify-between items-start mb-2">
                    <div>
                      <h4 className="font-medium">{mission.title}</h4>
                      <Badge variant="secondary" className="mt-1">{mission.category}</Badge>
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
          <div className="p-4 border-b bg-muted/20 flex flex-col sm:flex-row gap-4 items-center justify-between sticky top-0 z-10 backdrop-blur-md">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input 
                placeholder="Search activity..." 
                className="pl-9 w-full bg-background"
                value={activitySearch}
                onChange={e => setActivitySearch(e.target.value)}
              />
            </div>
            <div className="flex gap-2 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
              <Select defaultValue="all">
                <SelectTrigger className="w-[140px] bg-background">
                  <Filter className="w-4 h-4 mr-2" />
                  <SelectValue placeholder="Filter by" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Activity</SelectItem>
                  <SelectItem value="commits">Commits</SelectItem>
                  <SelectItem value="branches">Branches</SelectItem>
                  <SelectItem value="tags">Tags</SelectItem>
                  <SelectItem value="issues">Issues</SelectItem>
                  <SelectItem value="stars">Stars</SelectItem>
                  <SelectItem value="discussions">Discussions</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          
          <div className="p-10 text-center text-muted-foreground border-b" role="status">
            <Activity className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p>Verified activity is unavailable.</p>
            <p className="mt-2 text-sm">Historical device-only points and activity values are retained but are not shown as verified contributions.</p>
          </div>
        </TabsContent>

        <TabsContent value="mentions" className="p-0 m-0">
          <div className="p-12 text-center text-muted-foreground border-b">
            <AtSign className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Mentions Timeline</h3>
            <p className="mb-4">Posts and comments where {currentProfile.displayName} was mentioned.</p>
            
            <div className="max-w-xl mx-auto mt-8 space-y-4">
              {[1, 2].map((m) => (
                <div key={m} className="border rounded-[16px] p-4 bg-card text-left flex gap-4 cursor-pointer hover:border-primary/50 transition-colors" onClick={() => handleAction("View Mention Post")}>
                  <Avatar className="w-10 h-10">
                    <AvatarFallback>U{m}</AvatarFallback>
                  </Avatar>
                  <div className="flex-1">
                    <p className="text-sm"><span className="font-semibold">User {m}</span> mentioned {isCurrentUser ? 'you' : currentProfile.displayName} in a post</p>
                    <p className="text-sm text-muted-foreground mt-1">"Hey <span className="text-primary">@{currentProfile.username.substring(1)}</span> what are your thoughts on cognitive structures?"</p>
                    <p className="text-xs text-muted-foreground mt-2">{m * 2} hours ago</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="brains" className="p-0 m-0">
          <div className="p-12 text-center text-muted-foreground border-b">
            <Network className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Brain Repository</h3>
            <p className="mb-4">Brains you've created, forked, or contributed to will appear here.</p>
            <Link href="/library">
              <Button variant="outline">Go to Library</Button>
            </Link>
          </div>
        </TabsContent>

        <TabsContent value="posts" className="p-6 m-0 space-y-4">
          {/* F2: your own posts saved on this device. Shared posting is gated,
              so this is where a composed post stays reachable. */}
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
                    {post.communityName ? <span>c/{post.communityName}</span> : null}
                  </div>
                  {post.title ? <h4 className="text-sm font-semibold">{post.title}</h4> : null}
                  <p className="text-sm text-foreground/90 whitespace-pre-wrap">{post.content}</p>
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => {
                        if (!window.confirm("Delete this post from this device? This cannot be undone.")) return;
                        void myPosts.remove(post.id).catch((error) => {
                        toast({
                          title: "Post not deleted",
                          description: error instanceof Error ? error.message : "Could not delete this post.",
                          variant: "destructive",
                        });
                        });
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="favorites" className="p-0 m-0 bg-background/50">
          <div className="p-4 border-b flex flex-col sm:flex-row gap-4 items-center justify-between sticky top-0 z-10 backdrop-blur-md">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder="Find a favorite..." className="pl-9 w-full bg-background" />
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="font-semibold text-foreground">1</span> Favorite
            </div>
          </div>
          
          <div className="p-6 space-y-4">
            <div className="border rounded-[16px] p-5 bg-card hover:border-primary/50 transition-colors flex flex-col sm:flex-row gap-4 justify-between items-start">
              <div className="flex gap-4 items-start">
                <div className="w-12 h-12 rounded-[16px] bg-primary/10 flex items-center justify-center shrink-0 border border-primary/20">
                  <Brain className="w-6 h-6 text-primary" />
                </div>
                <div>
                  <h4 className="font-semibold text-lg flex items-center gap-2 hover:text-primary cursor-pointer transition-colors">
                    Cognitive Architecture Base
                  </h4>
                  <p className="text-sm text-muted-foreground mt-1 max-w-lg">
                    A foundational logic graph for modeling human cognitive biases and decision trees.
                  </p>
                  <div className="flex gap-3 mt-3 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1"><Star className="w-3 h-3 text-yellow-500 fill-yellow-500" /> 128</span>
                    <span className="flex items-center gap-1"><Network className="w-3 h-3" /> 45 Nodes</span>
                    <span>Updated 2 days ago</span>
                  </div>
                </div>
              </div>
              <div className="flex gap-2 w-full sm:w-auto">
                <Button variant="outline" size="sm" onClick={() => toast({ title: "Removed from favorites" })}>
                  <Star className="w-4 h-4 mr-2 text-yellow-500 fill-yellow-500" /> Unstar
                </Button>
                <Button size="sm">Open Brain</Button>
              </div>
            </div>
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
  return <Badge variant="outline" className="text-[10px] uppercase">Only me</Badge>;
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
          <Badge key={value} variant="secondary">{value}</Badge>
        ))}
      </div>
    </div>
  );
}
