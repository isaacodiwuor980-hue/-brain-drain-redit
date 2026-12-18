import { useState, useRef, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeft, Settings, Network, Target, Activity, Calendar, AtSign, Camera, Loader2 } from "lucide-react";
import { useProfile } from "@/hooks/use-profile";
import { useMissions } from "@/hooks/use-missions";
import { useAuth } from "@/components/auth/AuthContext";
import { isGuestUser } from "@/lib/user-data";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { EditProfileModal } from "@/profile/EditProfileModal";
import { ProfileNote } from "@/profile/ProfileNote";
import { UserProfile } from "@/lib/types";
import { useMyPosts } from "@/hooks/use-my-posts";
import { safeHref } from "@/lib/safe-href";

export function ProfilePage() {
  const { profile, isLoading: profileLoading, updateProfile } = useProfile();
  const { user } = useAuth();
  const localOwnerId = user?.uid ?? user?.id ?? null;
  const myPosts = useMyPosts(localOwnerId);
  const { missions, isLoading: missionsLoading } = useMissions();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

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
    } finally {
      uploadInFlightRef.current = false;
      setUploadingKind(null);
    }
  };


  const searchParams = new URLSearchParams(window.location.search);
  const targetUserId = searchParams.get("userId");
  const isCurrentUser = !targetUserId || targetUserId === "me" || Boolean(profile && targetUserId === profile.id);
  const canUploadProfileImages = Boolean(profile && user && !isGuestUser(user));
  const isUploadingProfileImage = uploadingKind !== null;

  // The profile route only has an authenticated self profile. A different
  // query-string user ID is not evidence that a public profile was fetched.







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


  return (
    <div className="max-w-4xl mx-auto border-x border-border/40 min-h-screen bg-background">
      {/* Sticky Profile Back Navigation */}
      <div className="sticky top-0 z-20 bg-background/80 backdrop-blur-xl border-b border-border/40 h-14 px-4 flex items-center gap-6">
        <button
          type="button"
          aria-label="Go back"
          onClick={() => {
            if (window.history.length > 1) window.history.back();
            else setLocation("/");
          }}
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
        {isCurrentUser && canUploadProfileImages && (
          <button
            type="button"
            aria-label={uploadingKind === "cover" ? "Uploading cover photo" : "Change cover photo"}
            aria-busy={uploadingKind === "cover"}
            disabled={isUploadingProfileImage}
            onClick={() => coverInputRef.current?.click()}
            className="absolute bottom-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 active:scale-95 transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 backdrop-blur-sm"
          >
            {uploadingKind === "cover" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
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
                <AvatarImage src={currentProfile.avatarUrl} alt={currentProfile.displayName} className="object-cover" />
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
                aria-label={uploadingKind === "avatar" ? "Uploading profile picture" : "Change profile picture"}
                aria-busy={uploadingKind === "avatar"}
                disabled={isUploadingProfileImage}
                onClick={() => avatarInputRef.current?.click()}
                className="absolute bottom-1 right-1 z-10 w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90 active:scale-95 transition-all cursor-pointer shadow-md ring-2 ring-background disabled:cursor-not-allowed disabled:opacity-60"
              >
                {uploadingKind === "avatar" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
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
            <Button
              variant="outline"
              className="font-bold rounded-full h-9 px-4 text-sm border-border hover:bg-muted/50 cursor-pointer"
              onClick={() => setIsEditModalOpen(true)}
            >
              Edit Profile
            </Button>
          </div>
        </div>

        {/* User Identity Details */}
        <div className="space-y-3.5">
          <div>
            <h1 className="text-2xl font-extrabold flex items-center gap-2 text-foreground tracking-tight leading-tight">
              {currentProfile.displayName}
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

          <p className="text-xs text-muted-foreground pt-1" role="status">
            Follower and following counts are unavailable until the server profile directory is enabled.
          </p>
          <div className="flex flex-wrap gap-2 pt-1 items-center">
            <Link
              href="/settings"
              aria-label="Open profile settings"
              className="inline-flex items-center justify-center rounded-full shrink-0 w-8 h-8 border border-border hover:bg-muted/50 transition-colors"
            >
              <Settings className="w-4 h-4" aria-hidden="true" />
            </Link>
          </div>
        </div>  </div>

        <EditProfileModal 
          isOpen={isEditModalOpen} 
          onClose={() => setIsEditModalOpen(false)} 
          profile={currentProfile as UserProfile}
          onSave={updateProfile}
        />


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
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Location</span>{currentProfile.personalDetails.location}</div>
                )}
                {currentProfile.personalDetails?.birthday && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Birthday</span>{currentProfile.personalDetails.birthday}</div>
                )}
                {currentProfile.personalDetails?.gender && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Gender</span>{currentProfile.personalDetails.gender}</div>
                )}
                {currentProfile.personalDetails?.languages && currentProfile.personalDetails.languages.length > 0 && (
                  <div><span className="text-muted-foreground block text-xs uppercase mb-1">Languages</span>{currentProfile.personalDetails.languages.join(", ")}</div>
                )}
              </div>
            </div>
          )}

          {/* Links */}
          {((currentProfile.personalDetails?.websiteLinks && currentProfile.personalDetails.websiteLinks.length > 0) || (currentProfile.personalDetails?.socialLinks && currentProfile.personalDetails.socialLinks.length > 0)) && (
            <div className="space-y-4">
              <h3 className="font-semibold text-lg border-b pb-2">Links</h3>
              <div className="flex flex-wrap gap-2 text-sm">
                {currentProfile.personalDetails?.websiteLinks?.map((link) => {
                  const href = safeHref(link);
                  const key = "website-" + link;
                  return href ? (
                    <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{link}</a>
                  ) : (
                    <span key={key} className="text-muted-foreground break-all">{link}</span>
                  );
                })}
                {currentProfile.personalDetails?.socialLinks?.map((link) => {
                  const href = safeHref(link);
                  const key = "social-" + link;
                  return href ? (
                    <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{link}</a>
                  ) : (
                    <span key={key} className="text-muted-foreground break-all">{link}</span>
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
        
        <TabsContent value="posts" className="p-6 m-0 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Posts on this device</h3>
              <p className="text-sm text-muted-foreground">
                Posts created in this browser for the active account. They remain local until shared posting is enabled.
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
              No posts on this device yet. Posts you compose while shared posting is paused will appear here.
            </div>
          ) : (
            <div className="space-y-3">
              {myPosts.posts.map((post) => (
                <article key={post.id} className="rounded-[16px] border bg-card p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <time dateTime={new Date(post.createdAt).toISOString()}>{new Date(post.createdAt).toLocaleDateString()}</time>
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
                </article>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="activity" className="p-8 m-0">
          <div className="text-center text-muted-foreground" role="status">
            <Activity className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p>Verified activity is unavailable.</p>
            <p className="mt-2 text-sm">Historical device-only points and activity values are retained but are not shown as verified contributions.</p>
          </div>
        </TabsContent>

        <TabsContent value="mentions" className="p-8 m-0">
          <div className="text-center text-muted-foreground" role="status">
            <AtSign className="w-12 h-12 mx-auto mb-4 opacity-50 text-primary" />
            <h3 className="text-lg font-medium text-foreground mb-2">Mentions unavailable</h3>
            <p>Mentions will appear when the server-backed mention index is available. No sample mentions are displayed.</p>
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

        <TabsContent value="favorites" className="p-8 m-0">
          <div className="text-center text-muted-foreground" role="status">
            <h3 className="text-lg font-medium text-foreground mb-2">Saved items unavailable</h3>
            <p>Favorites will appear when account-scoped saved-item storage is available. No sample favorites are displayed.</p>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}