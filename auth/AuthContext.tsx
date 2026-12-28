import { AgeCheckScreen } from "./AgeCheckScreen";
import { birthdayError } from "@/lib/signup-validation";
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
import { BrainCircuit, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { SignInScreen } from "./SignInScreen";
import { SignupWizard, type SignupWizardInput, type SignupWizardResult } from "./SignupWizard";
import {
  buildSignupProfilePatch,
  clearPendingSignup,
  readPendingSignup,
  stashPendingSignup,
  type SignupPersonalFields,
} from "@/lib/pending-signup";
import { assertPasswordNotLeaked } from "@/lib/leaked-password";
import { fullName, normalizeEmail, normalizePhone } from "@/lib/signup-validation";
import { buildProfilePatch, isEmptyProfilePatch } from "@/lib/profile-patch";
import { clearRecentSearches } from "@/lib/recent-searches";
import { setLocalAnalyticsOwner } from "@/lib/local-analytics-control";
import { safeStorage } from "@/lib/safe-storage";

interface AuthContextType {
  user: AppUser | null;
  profile: UserProfile | null;
  loading: boolean;
  isGuest: boolean;
  signIn: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (
    email: string,
    password: string,
    displayName: string,
    fields?: SignupPersonalFields,
  ) => Promise<SignupWizardResult>;
  openSignIn: () => void;
  openSignUp: () => void;
  logOut: () => Promise<void>;
  updateProfileData: (data: Partial<UserProfile>) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);
const GUEST_STORAGE_KEY = "brain-builder-guest";
const ONBOARDED_KEY = "brain-drain-onboarded";

type GuestProfile = UserProfile & { localOwnerId: string };

function hasAuthCallbackInUrl(): boolean {
  try {
    const url = new URL(window.location.href);
    return ["code", "token_hash", "error", "error_description"].some((key) => url.searchParams.has(key));
  } catch {
    return false;
  }
}

function makeGuestProfile(uid: string): GuestProfile {
  return {
    id: uid,
    localOwnerId: uid,
    username: `guest_${uid.substring(6, 11)}`,
    displayName: "Guest Builder",
    bio: "Exploring the limits of logic graphs and social knowledge.",
    followerCount: 0,
    followingCount: 0,
  };
}

function isOwnedGuestProfile(value: unknown, uid: string): value is GuestProfile {
  if (typeof value !== "object" || value === null) return false;
  const profile = value as Partial<GuestProfile>;
  return profile.id === uid && profile.localOwnerId === uid &&
    typeof profile.username === "string" && typeof profile.displayName === "string" &&
    typeof profile.bio === "string" && Number.isFinite(profile.followerCount) &&
    Number.isFinite(profile.followingCount);
}

async function readOwnedGuestProfile(uid: string): Promise<GuestProfile | null> {
  try {
    // The profile store uses the record's `id` as its IndexedDB key. Guest IDs
    // are already account-scoped; never read or write the legacy shared key.
    const cached = await idb.getStrict<unknown>("profile", uid);
    return isOwnedGuestProfile(cached, uid) ? cached : null;
  } catch {
    return null;
  }
}

function persistOwnedGuestProfile(guestProfile: GuestProfile): void {
  try {
    // Authoritative local profiles must not silently fall back to best-effort
    // storage. The guest UI can still render if this optional save fails.
    void idb.putStrict("profile", guestProfile).catch(() => undefined);
  } catch {
    // Local profile persistence is optional; the active guest remains usable.
  }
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

type AuthScreen = "none" | "signin" | "signup";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  // Set only once the server has returned this account's profile, so an outage
  // never locks anyone out behind the age check.
  const [serverProfileFor, setServerProfileFor] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authScreen, setAuthScreen] = useState<AuthScreen>("none");
  const [passwordRecoveryRequired, setPasswordRecoveryRequired] = useState(false);
  const authScreenRef = useRef<AuthScreen>("none");
  const guestSessionActiveRef = useRef(false);
  // An explicit or persisted guest choice wins over a late bootstrap event.
  const guestOverrideRef = useRef(false);
  const guestIdRef = useRef<string | null>(null);
  const authGenerationRef = useRef(0);
  const providerMountedRef = useRef(false);
  const currentUserIdRef = useRef<string | null>(null);
  const { toast } = useToast();
  useEffect(() => {
    setLocalAnalyticsOwner(user?.uid ?? user?.id ?? null);
  }, [user?.uid, user?.id]);
  const queryClient = useContext(QueryClientContext);
  const purgeQueryCache = useCallback(() => {
    try {
      queryClient?.clear();
    } catch {
      // Cache teardown must never block authentication transitions.
    }
  }, [queryClient]);

  const setAuthScreenSafe = useCallback((next: AuthScreen) => {
    authScreenRef.current = next;
    setAuthScreen(next);
  }, []);

  const openSignIn = useCallback(() => {
    setAuthScreenSafe("signin");
  }, [setAuthScreenSafe]);

  const openSignUp = useCallback(() => {
    setAuthScreenSafe("signup");
  }, [setAuthScreenSafe]);

  useEffect(() => {
    let mounted = true;
    providerMountedRef.current = true;
    const guestId = safeStorage.getItem(GUEST_STORAGE_KEY);
    guestIdRef.current = guestId;
    const storedSupabaseSession = supabaseAuth.getCurrentSession();
    guestSessionActiveRef.current = Boolean(guestId && !storedSupabaseSession);
    guestOverrideRef.current = Boolean(guestId && !storedSupabaseSession);

    const restoreGuestSession = (uid: string, requireOverride = true) => {
      const generation = authGenerationRef.current;
      const guestUser: AppUser = { id: uid, uid, displayName: "Guest Builder", email: null, photoURL: null };
      const defaultProfile = makeGuestProfile(uid);
      if (!mounted || !guestSessionActiveRef.current || authGenerationRef.current !== generation) return;

      // Render immediately; only the active guest's validated profile may be
      // loaded later, and a stale response must not replace a newer identity.
      currentUserIdRef.current = uid;
      setLocalAnalyticsOwner(uid);
      setUser(guestUser);
      setProfile(defaultProfile);
      setLoading(false);
      void readOwnedGuestProfile(uid).then((savedProfile) => {
        if (
          savedProfile &&
          mounted &&
          guestSessionActiveRef.current &&
          (!requireOverride || guestOverrideRef.current) &&
          currentUserIdRef.current === uid &&
          authGenerationRef.current === generation
        ) setProfile(savedProfile);
      });
    };

    const enterAutoGuest = () => {
      if (!mounted || guestOverrideRef.current || authScreenRef.current !== "none" || hasAuthCallbackInUrl()) {
        return false;
      }
      const autoGuestId = guestIdRef.current || `guest-${crypto.randomUUID().substring(0, 8)}`;
      guestIdRef.current = autoGuestId;
      safeStorage.setItem(GUEST_STORAGE_KEY, autoGuestId);
      safeStorage.setItem(ONBOARDED_KEY, "1");
      guestSessionActiveRef.current = true;
      // Leave guestOverrideRef false on automatic first-visit entry so a valid
      // Supabase session arriving later still upgrades the session seamlessly.
      supabaseAuth.clearLocalSession?.();
      const guestProfile = makeGuestProfile(autoGuestId);
      persistOwnedGuestProfile(guestProfile);
      restoreGuestSession(autoGuestId, false);
      return true;
    };

    // Restore a persisted guest only when there is no stored Supabase session.
    // If one exists, let Supabase validate it before deciding which account is active.
    if (guestId && guestOverrideRef.current) restoreGuestSession(guestId);

    const applySession = async (session: SupabaseAuthSession | null) => {
      if (!mounted || guestOverrideRef.current) return;
      const generation = ++authGenerationRef.current;
      const previousUserId = currentUserIdRef.current;
      const nextUserId = session?.user.id ?? null;
      if (previousUserId !== nextUserId) {
        purgeQueryCache();
        if (previousUserId) clearRecentSearches(previousUserId);
        else clearRecentSearches();
        // Close the analytics owner gap before child effects can record under
        // the previous account. The effect below remains a backstop.
        setLocalAnalyticsOwner(nextUserId);
      } else {
        setLocalAnalyticsOwner(nextUserId);
      }
      if (!session) {
        currentUserIdRef.current = null;
        const activeGuestId = guestIdRef.current;
        if (activeGuestId) {
          guestSessionActiveRef.current = true;
          guestOverrideRef.current = true;
          supabaseAuth.clearLocalSession?.();
          restoreGuestSession(activeGuestId);
        } else if (enterAutoGuest()) {
          setPasswordRecoveryRequired(false);
        } else {
          setUser(null);
          setProfile(null);
          setPasswordRecoveryRequired(false);
          setLoading(false);
        }
        return;
      }

      guestSessionActiveRef.current = false;
      guestIdRef.current = null;
      setAuthScreenSafe("none");
      currentUserIdRef.current = session.user.id;
      safeStorage.removeItem(GUEST_STORAGE_KEY);
      const nextUser = appUserFromSession(session);
      setUser(nextUser);
      setProfile(null);
      setLoading(false);

      try {
        const remoteProfile = await loadSupabaseProfile(session);
        if (!mounted || authGenerationRef.current !== generation) return;
        setServerProfileFor(session.user.id);

        // Email-confirmation flow: the wizard stashed birthday/gender/phone
        // locally because sign-up returned no session. Apply it once, for this
        // address only, then clear it so it can never leak to another account.
        const pending = readPendingSignup(session.user.email);
        if (!pending) {
          setProfile(remoteProfile);
          return;
        }
        try {
          const response = await api.request<{ profile: UserProfile }>("/api/me/profile", {
            method: "PATCH",
            headers: { Authorization: `Bearer ${session.access_token}` },
            json: buildSignupProfilePatch(pending, remoteProfile.personalDetails, {
              fillMissingOnly: true,
              existingDisplayName: remoteProfile.displayName,
            }),
            timeoutMs: 10_000,
          });
          // Keep the local draft until the server confirms the write. A failed
          // request must be retryable on the next sign-in without overwriting
          // profile values the user may have edited in the meantime.
          clearPendingSignup();
          if (!mounted || authGenerationRef.current !== generation) return;
          setProfile(response.profile);
        } catch (pendingError) {
          if (!mounted || authGenerationRef.current !== generation) return;
          console.error("Pending sign-up details failed to apply:", pendingError);
          setProfile(remoteProfile);
          toast({
            title: "Some details were not saved",
            description: "Your birthday and contact details will be added the next time you sign in, or you can add them in Edit profile.",
            variant: "destructive",
          });
        }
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

    void supabaseAuth.initialize()
      .then((initialSession) => {
        if (!mounted || guestOverrideRef.current || currentUserIdRef.current || initialSession) return;
        if (authScreenRef.current === "none" && !hasAuthCallbackInUrl()) {
          enterAutoGuest();
        }
      })
      .catch((error: unknown) => {
        if (!mounted || guestOverrideRef.current) return;
        console.error("Supabase Auth initialization failed:", error);
        const activeGuestId = guestIdRef.current;
        if (activeGuestId) {
          guestSessionActiveRef.current = true;
          guestOverrideRef.current = true;
          supabaseAuth.clearLocalSession?.();
          restoreGuestSession(activeGuestId);
        } else if (enterAutoGuest()) {
          // Allow local guest browsing when Supabase Auth cannot be reached on startup.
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
  }, [toast, purgeQueryCache, setAuthScreenSafe]);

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
      if (guestIdRef.current) {
        guestSessionActiveRef.current = true;
        guestOverrideRef.current = true;
      }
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
      guestIdRef.current = null;
      safeStorage.removeItem(GUEST_STORAGE_KEY);
      setAuthScreenSafe("none");
    } catch (error) {
      if (guestIdRef.current) {
        guestSessionActiveRef.current = true;
        guestOverrideRef.current = true;
      }
      const message = error instanceof Error ? error.message : "Could not sign in. Check your email and password.";
      toast({ title: "Sign-in failed", description: message, variant: "destructive" });
      throw error;
    } finally {
      setSigningIn(false);
    }
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    displayName: string,
    fields?: SignupPersonalFields,
  ): Promise<SignupWizardResult> => {
    const hadGuestSession = Boolean(user && isGuestUser(user));
    setSigningIn(true);
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    const normalizedEmail = normalizeEmail(email);
    try {
      await assertPasswordNotLeaked(password);
      const session = await supabaseAuth.signUpWithPassword(normalizedEmail, password, displayName);

      // No session means Supabase requires email confirmation first. Keep the
      // wizard's answers (birthday, gender, phone) until that address signs in,
      // and keep the local guest identity recoverable until a real session arrives.
      if (!session) {
        if (hadGuestSession) {
          guestSessionActiveRef.current = true;
          guestOverrideRef.current = true;
        }
        if (fields) {
          stashPendingSignup({
            email: normalizedEmail,
            displayName,
            fields,
            stashedAt: Date.now(),
          });
        }
        toast({ title: "Check your email", description: "Supabase sent a confirmation link. Confirm your email, then return here to sign in." });
        return { needsEmailConfirmation: true };
      }

      // The local guest identity is retired only after Supabase returns a real
      // session. Email-confirmation-only sign-ups remain recoverable.
      guestIdRef.current = null;
      safeStorage.removeItem(GUEST_STORAGE_KEY);

      if (fields) {
        const generation = authGenerationRef.current;
        try {
          const response = await api.request<{ profile: UserProfile }>("/api/me/profile", {
            method: "PATCH",
            headers: { Authorization: `Bearer ${session.access_token}` },
            json: buildSignupProfilePatch({ displayName, fields }),
            timeoutMs: 10_000,
          });
          if (
            providerMountedRef.current &&
            authGenerationRef.current === generation &&
            currentUserIdRef.current === session.user.id
          ) {
            setProfile(response.profile);
          }
        } catch (profileError) {
          console.error("Sign-up profile details failed to save:", profileError);
          toast({
            title: "Some details were not saved",
            description: "Your account exists. Add your birthday and contact details in Edit profile.",
            variant: "destructive",
          });
        }
      }

      toast({ title: "Account created", description: `Welcome, ${displayName.trim()}! Your account is ready.` });
      setAuthScreenSafe("none");
      return { needsEmailConfirmation: false };
    } catch (error) {
      if (hadGuestSession && guestIdRef.current) {
        guestSessionActiveRef.current = true;
        guestOverrideRef.current = true;
      }
      const message = error instanceof Error ? error.message : "Could not create account. Please try again.";
      toast({ title: "Sign-up failed", description: message, variant: "destructive" });
      throw error;
    } finally {
      setSigningIn(false);
    }
  };

  /**
   * Bridges the wizard to the existing provider contract. The wizard collects
   * first/last name (display name), birthday, gender + audience, credentials and
   * an optional unverified phone; nothing here invents an SMS capability.
   */
  const startSignUp = async (input: SignupWizardInput): Promise<SignupWizardResult> => {
    const displayName = fullName(input.firstName, input.lastName);
    return signUpWithEmail(normalizeEmail(input.email), input.password, displayName, {
      birthday: input.birthday,
      gender: input.gender,
      genderVisibility: input.genderVisibility,
      phone: input.phone ? (normalizePhone(input.phone) ?? undefined) : undefined,
    });
  };


  const continueAsGuest = (duringBootstrap = false): Promise<void> => {
    // During bootstrap, only allow guest mode when no Supabase session or
    // auth callback is waiting to be validated. This prevents a guest choice
    // from masking a valid account or OAuth callback.
    if (duringBootstrap && hasAuthCallbackInUrl()) return Promise.resolve();

    setAuthScreenSafe("none");
    guestOverrideRef.current = true;
    guestSessionActiveRef.current = true;
    // Switching to guest clears only this browser's cached Supabase session;
    // it does not call the global logout endpoint or revoke other devices.
    supabaseAuth.clearLocalSession?.();
    purgeQueryCache();
    const generation = ++authGenerationRef.current;
    const previousUserId = currentUserIdRef.current;
    if (previousUserId) {
      purgeQueryCache();
      clearRecentSearches(previousUserId);
      setLocalAnalyticsOwner(null);
    }
    const guestId = `guest-${crypto.randomUUID().substring(0, 8)}`;
    guestIdRef.current = guestId;
    safeStorage.setItem(GUEST_STORAGE_KEY, guestId);
    safeStorage.setItem(ONBOARDED_KEY, "1");
    const guestUser: AppUser = { id: guestId, uid: guestId, displayName: "Guest Builder", email: null, photoURL: null };
    const guestProfile = makeGuestProfile(guestId);
    if (!providerMountedRef.current || authGenerationRef.current !== generation) return Promise.resolve();
    currentUserIdRef.current = guestId;
    setLocalAnalyticsOwner(guestId);
    // Start the owner-scoped write without holding up the local guest UI.
    persistOwnedGuestProfile(guestProfile);
    setUser(guestUser);
    setProfile(guestProfile);
    setLoading(false);
    return Promise.resolve();
  };

  const logOut = async () => {
    authGenerationRef.current += 1;
    setAuthScreenSafe("signin");
    clearRecentSearches(user?.uid ?? user?.id ?? currentUserIdRef.current);
    setLocalAnalyticsOwner(null);
    guestOverrideRef.current = false;
    guestSessionActiveRef.current = false;
    guestIdRef.current = null;
    safeStorage.removeItem(GUEST_STORAGE_KEY);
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
    // Single choke point: callers may hand us a whole profile document, but only
    // fields the API accepts are sent. The strict PATCH schema was rejecting
    // `id`, `followerCount`, `bookmarkedPostIds`, etc., which silently broke
    // profile edits for signed-in accounts.
    const patch = buildProfilePatch(data);
    if (isEmptyProfilePatch(patch)) throw new Error("No profile changes to save.");
    const generation = authGenerationRef.current;
    const stillCurrent = () => providerMountedRef.current && authGenerationRef.current === generation;
    let updatedProfile = { ...profile, ...patch };
    try {
      if (isGuestUser(user)) {
        const guestProfile: GuestProfile = {
          ...updatedProfile,
          id: user.uid,
          localOwnerId: user.uid,
        };
        await idb.putStrict("profile", guestProfile);
        updatedProfile = guestProfile;
      } else {
        const session = await supabaseAuth.getSession();
        if (!session || session.user.id !== user.uid || !stillCurrent()) {
          throw new Error("Your session changed before the profile could be saved.");
        }
        const response = await api.request<{ profile: UserProfile }>("/api/me/profile", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${session.access_token}` },
          json: patch,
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
    await assertPasswordNotLeaked(password);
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

  if (!user || authScreen !== "none") {
    if (authScreen === "signup") {
      return (
        <SignupWizard
          signingIn={signingIn}
          onCancel={() => setAuthScreenSafe(user ? "none" : "signin")}
          onSignUp={startSignUp}
          onResendConfirmation={(email) => supabaseAuth.resendSignupConfirmation(email)}
        />
      );
    }
    return (
      <SignInScreen
        signingIn={signingIn}
        onGoogleSignIn={signIn}
        onEmailSignIn={signInWithEmail}
        onCreateAccount={() => setAuthScreenSafe("signup")}
        onContinueAsGuest={async () => {
          if (user && isGuestUser(user)) {
            setAuthScreenSafe("none");
            return;
          }
          await continueAsGuest();
        }}
        onBackToFeed={user ? () => setAuthScreenSafe("none") : undefined}
        onPasswordReset={async (email) => {
          const trimmedEmail = email.trim();
          if (!trimmedEmail) {
            toast({ title: "Email required", description: "Enter your account email address first, then click Forgot password.", variant: "destructive" });
            return;
          }
          try {
            await supabaseAuth.resetPasswordForEmail(trimmedEmail);
            toast({ title: "Password reset email sent", description: "Check your inbox for a secure Supabase password recovery link." });
          } catch (error) {
            toast({ title: "Could not send reset email", description: error instanceof Error ? error.message : "Try again later.", variant: "destructive" });
          }
        }}
      />
    );
  }

  const isMember = !isGuestUser(user);
  if (
    isMember && !signingIn && profile && serverProfileFor === user.uid &&
    birthdayError(profile.personalDetails?.birthday ?? "") !== null
  ) {
    return (
      <AgeCheckScreen
        onConfirm={(birthday) =>
          updateProfileData({
            personalDetails: {
              ...profile.personalDetails,
              birthday,
              visibility: { ...profile.personalDetails?.visibility, birthday: "only_me" },
            },
          })
        }
        onSignOut={logOut}
      />
    );
  }

  return (
    <AuthContext.Provider value={{ user, profile, loading, isGuest: isGuestUser(user), signIn, signInWithEmail, signUpWithEmail, openSignIn, openSignUp, logOut, updateProfileData }}>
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

