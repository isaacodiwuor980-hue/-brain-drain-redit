import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { UserProfile } from "@/lib/types";
import { AppUser, isGuestUser } from "@/lib/user-data";
import { idb } from "@/lib/db";
import { api } from "@/lib/api-client";
import { supabaseAuth, type SupabaseAuthSession, type SupabaseAuthUser } from "@/lib/supabase-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrainCircuit, UserRound, Mail, Lock, User as UserIcon, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { OnboardingTour } from "@/components/onboarding/OnboardingTour";

interface AuthContextType {
  user: AppUser | null;
  profile: UserProfile | null;
  loading: boolean;
  isGuest: boolean;
  signIn: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  logOut: () => Promise<void>;
  updateProfileData: (data: Partial<UserProfile>) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);
const GUEST_STORAGE_KEY = "brain-builder-guest";
const GUEST_PROFILE_ID = "guest-profile";
const ONBOARDED_KEY = "brain-drain-onboarded";

function hasAuthCallbackInUrl(): boolean {
  try {
    const url = new URL(window.location.href);
    return ["code", "token_hash", "error", "error_description"].some((key) => url.searchParams.has(key));
  } catch {
    return false;
  }
}

function makeGuestProfile(uid: string): UserProfile {
  return {
    id: uid,
    username: `guest_${uid.substring(6, 11)}`,
    displayName: "Guest Builder",
    bio: "Exploring the limits of logic graphs and social knowledge.",
    followerCount: 0,
    followingCount: 0,
  };
}

function userMetadata(user: SupabaseAuthUser, key: string): string | null {
  const value = user.user_metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function appUserFromSession(session: SupabaseAuthSession): AppUser {
  return {
    id: session.user.id,
    uid: session.user.id,
    displayName: userMetadata(session.user, "display_name") ||
      userMetadata(session.user, "full_name") ||
      userMetadata(session.user, "name"),
    email: session.user.email || null,
    photoURL: userMetadata(session.user, "avatar_url") || userMetadata(session.user, "picture"),
  };
}

async function loadSupabaseProfile(session: SupabaseAuthSession): Promise<UserProfile> {
  const response = await api.get<{ profile: UserProfile }>("/api/me/profile", {
    headers: { Authorization: `Bearer ${session.access_token}` },
    retries: 1,
    timeoutMs: 10_000,
  });
  return response.profile;
}

function fallbackProfile(user: AppUser): UserProfile {
  return {
    id: user.uid,
    username: `user_${user.uid.replace(/-/g, "").substring(0, 12)}`,
    displayName: user.displayName || "Builder",
    bio: "",
    avatarUrl: user.photoURL || undefined,
    followerCount: 0,
    followingCount: 0,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [passwordRecoveryRequired, setPasswordRecoveryRequired] = useState(false);
  const guestSessionActiveRef = useRef(false);
  // An explicit or persisted guest choice wins over a late bootstrap event.
  const guestOverrideRef = useRef(false);
  const authGenerationRef = useRef(0);
  const providerMountedRef = useRef(false);
  const currentUserIdRef = useRef<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    try { return !localStorage.getItem(ONBOARDED_KEY); }
    catch { return true; }
  });
  const { toast } = useToast();

  // Purge cached results across account transitions; safe when no QueryClientProvider exists.
  const queryClient = useContext(QueryClientContext);
  const purgeQueryCache = useCallback(() => {
    try { queryClient?.clear(); }
    catch { /* cache teardown must never block authentication */ }
  }, [queryClient]);

  const finishOnboarding = () => {
    try { localStorage.setItem(ONBOARDED_KEY, "1"); } catch { /* storage is optional */ }
    setShowOnboarding(false);
  };

  useEffect(() => {
    let mounted = true;
    providerMountedRef.current = true;
    let guestId: string | null = null;
    try { guestId = localStorage.getItem(GUEST_STORAGE_KEY); } catch { guestId = null; }
    const storedSupabaseSession = supabaseAuth.getCurrentSession();
    guestSessionActiveRef.current = Boolean(guestId && !storedSupabaseSession);
    guestOverrideRef.current = Boolean(guestId && !storedSupabaseSession);

    const restoreGuestSession = (uid: string) => {
      const generation = authGenerationRef.current;
      const guestUser: AppUser = { id: uid, uid, displayName: "Guest Builder", email: null, photoURL: null };
      const defaultProfile = makeGuestProfile(uid);
      if (!mounted || !guestSessionActiveRef.current || authGenerationRef.current !== generation) return;

      // Render the local guest immediately. Loading an optional saved profile
      // must never hold the entire application behind an IndexedDB request.
      setUser(guestUser);
      setProfile(defaultProfile);
      setLoading(false);

      void idb.get<UserProfile>("profile", GUEST_PROFILE_ID)
        .then((savedProfile) => {
          if (
            mounted &&
            guestSessionActiveRef.current &&
            authGenerationRef.current === generation &&
            savedProfile
          ) setProfile(savedProfile);
        })
        .catch(() => undefined);
    };

    // Restore a persisted guest only when there is no stored Supabase session.
    // If one exists, let Supabase validate it before deciding which account is active.
    if (guestId && guestOverrideRef.current) restoreGuestSession(guestId);

    const applySession = async (session: SupabaseAuthSession | null) => {
      if (!mounted || guestOverrideRef.current) return;
      const generation = ++authGenerationRef.current;
      const previousUserId = currentUserIdRef.current;
      const nextUserId = session?.user.id ?? null;
      if (previousUserId !== nextUserId) purgeQueryCache();
      if (!session) {
        currentUserIdRef.current = null;
        if (guestId) {
          guestSessionActiveRef.current = true;
          guestOverrideRef.current = true;
          supabaseAuth.clearLocalSession();
          restoreGuestSession(guestId);
        } else {
          setUser(null);
          setProfile(null);
          setPasswordRecoveryRequired(false);
          setLoading(false);
        }
        return;
      }

      guestSessionActiveRef.current = false;
      currentUserIdRef.current = session.user.id;
      try { localStorage.removeItem(GUEST_STORAGE_KEY); } catch { /* best-effort */ }
      const nextUser = appUserFromSession(session);
      setUser(nextUser);
      setProfile(null);
      setLoading(false);

      try {
        const remoteProfile = await loadSupabaseProfile(session);
        if (!mounted || authGenerationRef.current !== generation) return;
        setProfile(remoteProfile);
      } catch (error) {
        if (!mounted || authGenerationRef.current !== generation) return;
        console.error("Supabase profile fetch failed:", error);
        setProfile(fallbackProfile(nextUser));
        toast({
          title: "Profile sync issue",
          description: "You are signed in, but your profile could not be loaded from the server. Check your connection and retry.",
          variant: "destructive",
        });
      }
    };

    const unsubscribe = supabaseAuth.subscribe((event, session) => {
      if (guestOverrideRef.current) return;
      if (event === "PASSWORD_RECOVERY") {
        setPasswordRecoveryRequired(true);
        void applySession(session);
        return;
      }
      if (event === "TOKEN_REFRESHED") {
        if (session && currentUserIdRef.current === session.user.id) {
          setUser(appUserFromSession(session));
        }
        return;
      }
      if (event === "USER_UPDATED") {
        if (session && currentUserIdRef.current === session.user.id) {
          setUser(appUserFromSession(session));
          const generation = authGenerationRef.current;
          void loadSupabaseProfile(session)
            .then(nextProfile => {
              if (providerMountedRef.current && currentUserIdRef.current === session.user.id && authGenerationRef.current === generation) setProfile(nextProfile);
            })
            .catch(() => undefined);
        }
        return;
      }
      void applySession(session);
    });

    void supabaseAuth.initialize().catch((error: unknown) => {
      if (!mounted || guestOverrideRef.current) return;
      console.error("Supabase Auth initialization failed:", error);
      if (guestId) {
        guestSessionActiveRef.current = true;
        guestOverrideRef.current = true;
        supabaseAuth.clearLocalSession();
        restoreGuestSession(guestId);
      } else {
        setUser(null);
        setProfile(null);
        setLoading(false);
        toast({
          title: "Authentication unavailable",
          description: "Supabase Auth could not be reached. Continue as a guest or retry sign-in when your connection is available.",
          variant: "destructive",
        });
      }
    });

    return () => {
      mounted = false;
      providerMountedRef.current = false;
      authGenerationRef.current += 1;
      unsubscribe();
    };
  }, [toast, purgeQueryCache]);

  const signIn = async () => {
    if (!supabaseAuth.isConfigured()) {
      toast({ title: "Authentication not configured", description: "Set the Supabase URL and publishable key for this environment.", variant: "destructive" });
      return;
    }
    setSigningIn(true);
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    // Keep a guest identity recoverable until Supabase confirms sign-in.
    // applySession() removes the guest key only after a valid session arrives.
    try {
      await supabaseAuth.signInWithGoogle();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not start Google sign-in.";
      toast({ title: "Sign-in failed", description: message, variant: "destructive" });
      setSigningIn(false);
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setSigningIn(true);
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    try {
      await supabaseAuth.signInWithPassword(email, password);
      try { localStorage.removeItem(GUEST_STORAGE_KEY); } catch { /* best-effort */ }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not sign in. Check your email and password.";
      toast({ title: "Sign-in failed", description: message, variant: "destructive" });
      throw error;
    } finally {
      setSigningIn(false);
    }
  };

  const signUpWithEmail = async (email: string, password: string, displayName: string) => {
    const hadGuestSession = Boolean(user && isGuestUser(user));
    setSigningIn(true);
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    try {
      const session = await supabaseAuth.signUpWithPassword(email, password, displayName);
      if (session) {
        // The local guest identity is retired only after Supabase returns a
        // real session. Email-confirmation-only sign-ups remain recoverable.
        try { localStorage.removeItem(GUEST_STORAGE_KEY); } catch { /* best-effort */ }
        toast({ title: "Account created", description: `Welcome, ${displayName.trim()}! Your account is ready.` });
      } else {
        if (hadGuestSession) {
          guestSessionActiveRef.current = true;
          guestOverrideRef.current = true;
        }
        toast({ title: "Check your email", description: "Supabase sent a confirmation link. Confirm your email, then return here to sign in." });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not create account. Please try again.";
      toast({ title: "Sign-up failed", description: message, variant: "destructive" });
      throw error;
    } finally {
      setSigningIn(false);
    }
  };

  const continueAsGuest = (duringBootstrap = false): Promise<void> => {
    // During bootstrap, only allow guest mode when no Supabase session or
    // auth callback is waiting to be validated. This prevents a guest choice
    // from masking a valid account or OAuth callback.
    if (duringBootstrap && hasAuthCallbackInUrl()) return Promise.resolve();

    guestOverrideRef.current = true;
    guestSessionActiveRef.current = true;
    // Switching to guest clears only this browser's cached Supabase session;
    // it does not call the global logout endpoint or revoke other devices.
    supabaseAuth.clearLocalSession();
    purgeQueryCache();
    const generation = ++authGenerationRef.current;
    const guestId = `guest-${crypto.randomUUID().substring(0, 8)}`;
    try { localStorage.setItem(GUEST_STORAGE_KEY, guestId); } catch { /* best-effort */ }
    const guestUser: AppUser = { id: guestId, uid: guestId, displayName: "Guest Builder", email: null, photoURL: null };
    const guestProfile = makeGuestProfile(guestId);

    if (!providerMountedRef.current || authGenerationRef.current !== generation) return;
    // Do not wait on optional local profile persistence before opening the app.
    try { void idb.put("profile", { ...guestProfile, id: GUEST_PROFILE_ID }).catch(() => undefined); }
    catch { /* local profile is optional */ }
    setUser(guestUser);
    setProfile(guestProfile);
    setLoading(false);
    return Promise.resolve();
  };

  const logOut = async () => {
    authGenerationRef.current += 1;
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    try { localStorage.removeItem(GUEST_STORAGE_KEY); } catch { /* best-effort */ }
    if (user && isGuestUser(user)) {
      purgeQueryCache();
      currentUserIdRef.current = null;
      setUser(null);
      setProfile(null);
      setLoading(false);
      return;
    }
    try {
      await supabaseAuth.signOut();
      purgeQueryCache();
      currentUserIdRef.current = null;
      setUser(null);
      setProfile(null);
      setPasswordRecoveryRequired(false);
      setLoading(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not sign out.";
      toast({ title: "Sign-out failed", description: message, variant: "destructive" });
    }
  };

  const updateProfileData = async (data: Partial<UserProfile>) => {
    if (!user || !profile) throw new Error("Your profile is not available yet. Please try again.");
    const generation = authGenerationRef.current;
    const stillCurrent = () => providerMountedRef.current && authGenerationRef.current === generation;
    let updatedProfile = { ...profile, ...data };
    try {
      if (isGuestUser(user)) {
        await idb.putStrict("profile", { ...updatedProfile, id: GUEST_PROFILE_ID });
      } else {
        const session = await supabaseAuth.getSession();
        if (!session || session.user.id !== user.uid || !stillCurrent()) {
          throw new Error("Your session changed before the profile could be saved.");
        }
        const response = await api.request<{ profile: UserProfile }>("/api/me/profile", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${session.access_token}` },
          json: data,
          timeoutMs: 10_000,
        });
        if (!stillCurrent() || supabaseAuth.getCurrentSession()?.user.id !== user.uid) {
          throw new Error("Your session changed during the profile save; its result may be uncertain.");
        }
        updatedProfile = response.profile;
      }
      if (!stillCurrent()) throw new Error("Your session changed during the profile save; its result may be uncertain.");
      setProfile(updatedProfile);
    } catch (error) {
      console.error("Profile update failed:", error);
      throw error;
    }
  };

  const completePasswordRecovery = async (password: string) => {
    if (password.length < 8) throw new Error("Use at least 8 characters for your new password.");
    await supabaseAuth.updateUser({ password });
    setPasswordRecoveryRequired(false);
    toast({ title: "Password updated", description: "Your Supabase account password has been changed." });
  };

  if (loading) {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-background gap-4 p-6">
        <BrainCircuit className="w-12 h-12 text-primary animate-pulse" />
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Checking your saved session…</span>
        </div>
        <p className="max-w-sm text-center text-xs text-muted-foreground">
          Supabase is taking longer than usual. You can continue locally without waiting. This clears the saved sign-in on this browser only; other devices stay signed in.
        </p>
        {!hasAuthCallbackInUrl() && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void continueAsGuest(true)}
          >
            Continue as Guest — this device only
          </Button>
        )}
      </div>
    );
  }

  if (passwordRecoveryRequired) {
    return <PasswordRecoveryScreen onSubmit={completePasswordRecovery} onCancel={() => setPasswordRecoveryRequired(false)} />;
  }

  if (!user) {
    if (showOnboarding) {
      return (
        <OnboardingTour
          onFinish={finishOnboarding}
          onTrySample={async () => {
            try { sessionStorage.setItem("brain-drain-open-sample", "1"); } catch { /* optional */ }
            finishOnboarding();
            await continueAsGuest();
          }}
        />
      );
    }
    return (
      <SignInScreen
        signingIn={signingIn}
        onGoogleSignIn={signIn}
        onEmailSignIn={signInWithEmail}
        onEmailSignUp={signUpWithEmail}
        onContinueAsGuest={continueAsGuest}
        onPasswordReset={async (email) => {
          try {
            await supabaseAuth.resetPasswordForEmail(email);
            toast({ title: "Password reset email sent", description: "Check your inbox for a secure Supabase password recovery link." });
          } catch (error) {
            toast({ title: "Could not send reset email", description: error instanceof Error ? error.message : "Try again later.", variant: "destructive" });
          }
        }}
      />
    );
  }

  return (
    <AuthContext.Provider value={{ user, profile, loading, isGuest: isGuestUser(user), signIn, signInWithEmail, signUpWithEmail, logOut, updateProfileData }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);

interface PasswordRecoveryScreenProps {
  onSubmit: (password: string) => Promise<void>;
  onCancel: () => void;
}

function PasswordRecoveryScreen({ onSubmit, onCancel }: PasswordRecoveryScreenProps) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (password.length < 8 || password !== confirm) {
      toast({ title: "Check your password", description: password !== confirm ? "The passwords do not match." : "Use at least 8 characters.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try { await onSubmit(password); }
    catch (error) { toast({ title: "Password not updated", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" }); }
    finally { setBusy(false); }
  };
  return (
    <div className="h-screen w-full flex items-center justify-center bg-background p-6">
      <form onSubmit={submit} className="w-full max-w-md bg-card border rounded-2xl p-8 space-y-4">
        <h1 className="text-xl font-bold">Set a new password</h1>
        <p className="text-sm text-muted-foreground">Choose a new password for your Supabase account.</p>
        <div className="space-y-1"><Label htmlFor="new-password">New password</Label><Input id="new-password" type="password" minLength={8} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required /></div>
        <div className="space-y-1"><Label htmlFor="confirm-password">Confirm password</Label><Input id="confirm-password" type="password" minLength={8} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} required /></div>
        <Button className="w-full" type="submit" disabled={busy}>{busy ? "Updating…" : "Update password"}</Button>
        <Button className="w-full" type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </form>
    </div>
  );
}

interface SignInScreenProps {
  signingIn: boolean;
  onGoogleSignIn: () => Promise<void>;
  onEmailSignIn: (email: string, password: string) => Promise<void>;
  onEmailSignUp: (email: string, password: string, displayName: string) => Promise<void>;
  onContinueAsGuest: () => Promise<void>;
  onPasswordReset: (email: string) => Promise<void>;
}

function SignInScreen({ signingIn, onGoogleSignIn, onEmailSignIn, onEmailSignUp, onContinueAsGuest, onPasswordReset }: SignInScreenProps) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || signingIn) return;
    setSubmitting(true);
    try {
      if (mode === "signin") await onEmailSignIn(email, password);
      else {
        if (!displayName.trim()) throw new Error("Please enter your display name.");
        await onEmailSignUp(email, password, displayName);
      }
    } catch { /* provider methods display a toast */ }
    finally { setSubmitting(false); }
  };

  return (
    <div className="h-screen w-full flex flex-col items-center justify-center bg-background p-6 overflow-y-auto">
      <div className="max-w-md w-full bg-card border rounded-[16px] p-8 text-center shadow-lg">
        <div className="w-16 h-16 bg-primary/10 text-primary rounded-[16px] flex items-center justify-center mx-auto mb-6"><BrainCircuit className="w-8 h-8" /></div>
        <h1 className="text-2xl font-bold mb-2">Welcome to MindSpool</h1>
        <p className="text-sm font-semibold text-primary mb-1">A Social Intelligence Network</p>
        <p className="text-muted-foreground mb-6 text-sm leading-relaxed">
          A social intelligence network for sharing ideas, asking better questions, and building practical knowledge together.
        </p>
        <p className="text-xs text-muted-foreground/70 italic mb-6">Built for learning, useful discussion, and collective thinking.</p>
        <form onSubmit={handleSubmit} className="space-y-3 text-left mb-3">
          {mode === "signup" && <div className="space-y-1.5"><Label htmlFor="displayName" className="text-xs font-medium">Display name</Label><div className="relative"><UserIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><Input id="displayName" type="text" placeholder="Your name" value={displayName} onChange={e => setDisplayName(e.target.value)} className="pl-9" required autoComplete="name" /></div></div>}
          <div className="space-y-1.5"><Label htmlFor="email" className="text-xs font-medium">Email</Label><div className="relative"><Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><Input id="email" type="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} className="pl-9" required autoComplete="email" /></div></div>
          <div className="space-y-1.5"><Label htmlFor="password" className="text-xs font-medium">Password</Label><div className="relative"><Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><Input id="password" type="password" placeholder={mode === "signup" ? "At least 8 characters" : "Your password"} value={password} onChange={e => setPassword(e.target.value)} className="pl-9" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></div></div>
          <Button type="submit" disabled={submitting || signingIn} className="w-full py-3 rounded-[12px]">{submitting || signingIn ? "Please wait..." : mode === "signin" ? "Sign in" : "Create account"}</Button>
        </form>
        {mode === "signin" && <button type="button" className="text-xs text-primary hover:underline mb-3" onClick={() => void onPasswordReset(email)}>Forgot password?</button>}
        <p className="text-xs text-muted-foreground mb-4">{mode === "signin" ? "Don't have an account? " : "Already have an account? "}<button type="button" onClick={() => setMode(mode === "signin" ? "signup" : "signin")} className="text-primary hover:underline font-medium">{mode === "signin" ? "Sign up" : "Sign in"}</button></p>
        <div className="flex items-center gap-3 my-4"><div className="flex-1 h-px bg-border" /><span className="text-xs text-muted-foreground">or</span><div className="flex-1 h-px bg-border" /></div>
        <div className="space-y-3">
          <Button onClick={onGoogleSignIn} disabled={signingIn || submitting} variant="outline" className="w-full py-3 rounded-[12px] gap-2">
            <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
            Continue with Google
          </Button>
          <Button onClick={onContinueAsGuest} variant="ghost" className="w-full py-3 rounded-[12px] gap-2 text-muted-foreground"><UserRound className="w-5 h-5" />Continue as Guest</Button>
          <p className="text-xs text-muted-foreground pt-2">Guest mode stores everything on this device. Sign in later to sync across devices.</p>
        </div>
      </div>
    </div>
  );
}
