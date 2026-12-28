/**
 * components/onboarding/OnboardingFlow.tsx — Multi-step new-user onboarding.
 *
 * Drives the 5-step onboarding state machine defined in
 * api-server/src/routes/onboarding.ts:
 *   profile -> interests -> personality -> experts -> done
 *
 * Each step:
 *   - Renders its UI.
 *   - On "Next", advances server state via onboardingApi.advance().
 *   - On "Back", allows navigation back to previous step (locally — server
 *     state is forward-only, so we don't call advance on back).
 *
 * The component is designed to be embedded in a full-screen route (e.g.
 * /onboarding) for first-time users. Restart-able: if the user abandons
 * mid-flow and returns, they resume from their last completed step.
 */
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Brain, User, Sparkles, GraduationCap } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  onboardingApi,
  personalityApi,
  expertsApi,
  type OnboardingStep,
  type OnboardingState,
  type ExpertApplicationInput,
} from "@/lib/api/community";
import { ApiError } from "@/lib/api-client";
import { useAuth } from "@/components/auth/AuthContext";
import { cn } from "@/lib/utils";
import { useLocation } from "wouter";

type Phase = "loading" | "step" | "submitting" | "review" | "done";

const STEP_ORDER: OnboardingStep[] = ["profile", "interests", "personality", "experts", "done"];
const STEP_INDEX: Record<OnboardingStep, number> = {
  profile: 0, interests: 1, personality: 2, experts: 3, done: 4,
};

const STEP_META: Record<OnboardingStep, { label: string; icon: typeof User }> = {
  profile:     { label: "Profile",     icon: User           },
  interests:   { label: "Interests",   icon: Sparkles       },
  personality: { label: "Personality", icon: Brain          },
  experts:     { label: "Experts",     icon: GraduationCap  },
  done:        { label: "Done",        icon: CheckCircle2   },
};

interface OnboardingFlowProps {
  /** Called when onboarding completes (or user already done on mount). */
  onComplete?: () => void;
  /** Called when user explicitly skips (optional). */
  onSkip?: () => void;
}

function createOnboardingOperationId(): string {
  if (typeof globalThis.crypto?.randomUUID !== "function") {
    throw new Error("Secure operation IDs are unavailable in this browser.");
  }
  return globalThis.crypto.randomUUID();
}

export function OnboardingFlow({ onComplete, onSkip }: OnboardingFlowProps) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const auth = useAuth();
  // Retain the same idempotency key while a transition result is uncertain.
  // This lets the server replay a committed step after a lost HTTP response.
  const pendingOperationIdsRef = useRef(new Map<string, {
    operationId: string;
    scratch: Record<string, unknown>;
  }>());
  const [phase, setPhase] = useState<Phase>("loading");
  const [state, setState] = useState<OnboardingState | null>(null);
  // Back is a read-only review of an earlier step. The server checkpoint stays
  // unchanged until the user returns to it and explicitly advances forward.
  const [viewStep, setViewStep] = useState<OnboardingStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);

  // Scratch state for each step (kept locally, persisted on advance).
  const [profileScratch, setProfileScratch] = useState({
    displayName: "",
    bio: "",
  });
  const [interestsScratch, setInterestsScratch] = useState<string[]>([]);
  const [expertScratch, setExpertScratch] = useState<ExpertApplicationInput | null>(null);

  // ----- Load existing onboarding state on mount ---------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (auth?.isGuest) {
        await Promise.resolve();
        if (cancelled) return;
        setErrorStatus(401);
        setError("Sign in to save account onboarding across devices, or head back to the Home Feed as a guest.");
        setPhase("step");
        return;
      }
      try {
        // Start an onboarding row if none exists yet.
        await onboardingApi.start();
        const s = await onboardingApi.get();
        if (cancelled) return;
        setState(s);
        setViewStep(null);
        setError(null);
        setErrorStatus(null);
        setProfileScratch({
          displayName: typeof s.scratch.displayName === "string" ? s.scratch.displayName : "",
          bio: typeof s.scratch.bio === "string" ? s.scratch.bio : "",
        });
        const interests = s.scratch.interests;
        if (Array.isArray(interests)) {
          setInterestsScratch(interests.filter((item): item is string => typeof item === "string"));
        }
        if (s.currentStep === "done") {
          setPhase("done");
          onCompleteRef.current?.();
          return;
        }
        setPhase("step");
      } catch (err) {
        if (cancelled) return;
        const status = err instanceof ApiError ? err.status : null;
        const msg = err instanceof ApiError
          ? (err.status === 401 ? "Please sign in to continue." : `Server error (${err.status}).`)
          : "Network error.";
        setErrorStatus(status);
        setError(msg);
        setPhase("step");
      }
    })();
    return () => { cancelled = true; };
  }, [retryNonce, auth?.isGuest]);

  // ----- Advance to next step ---------------------------------------------
  const advance = useCallback(async (nextStep: OnboardingStep, scratch?: Record<string, unknown>) => {
    if (!state) return;
    const operationKey = `${state.revision}:${nextStep}`;
    const requestedScratch = scratch ?? {};
    let pending = pendingOperationIdsRef.current.get(operationKey);
    try {
      if (!pending) {
        const serialized = JSON.stringify(requestedScratch);
        if (typeof serialized !== "string") throw new Error("The onboarding data could not be serialized safely.");
        pending = {
          operationId: createOnboardingOperationId(),
          scratch: JSON.parse(serialized) as Record<string, unknown>,
        };
        pendingOperationIdsRef.current.set(operationKey, pending);
      } else if (JSON.stringify(pending.scratch) !== JSON.stringify(requestedScratch)) {
        toast({
          title: "Previous save still unconfirmed",
          description: "The previous submitted values will be retried first. Your newer edits are not included in that retry.",
        });
      }
    } catch (error) {
      toast({
        title: "Secure save unavailable",
        description: error instanceof Error ? error.message : "Reload in a secure browser context before continuing.",
        variant: "destructive",
      });
      return;
    }
    setPhase("submitting");
    try {
      await onboardingApi.advance(nextStep, state.revision, pending.operationId, pending.scratch);
      const s = await onboardingApi.get();
      pendingOperationIdsRef.current.delete(operationKey);
      setState(s);
      setViewStep(null);
      if (s.currentStep === "done") {
        setPhase("done");
        onCompleteRef.current?.();
        return;
      }
      setPhase("step");
    } catch (err) {
      // A timeout can happen after the server has committed the transition.
      // Fetch the authoritative revision before allowing a second write.
      let latest: OnboardingState | null = null;
      try {
        latest = await onboardingApi.get();
      } catch {
        // Preserve the last known state and never blindly replay the write.
      }
      if (latest) {
        setState(latest);
        setViewStep(null);
        if (latest.currentStep === nextStep && latest.revision > state.revision) {
          pendingOperationIdsRef.current.delete(operationKey);
          if (latest.currentStep === "done") {
            setPhase("done");
            onCompleteRef.current?.();
            return;
          }
          setPhase("step");
          toast({ title: "Progress saved", description: "Your onboarding step was confirmed by the server." });
          return;
        }
        if (latest.revision !== state.revision || latest.currentStep !== state.currentStep) {
          // Another session moved the checkpoint. Do not reuse this operation
          // against the newly-loaded revision.
          pendingOperationIdsRef.current.delete(operationKey);
          setProfileScratch({
            displayName: typeof latest.scratch.displayName === "string" ? latest.scratch.displayName : "",
            bio: typeof latest.scratch.bio === "string" ? latest.scratch.bio : "",
          });
          const interests = latest.scratch.interests;
          if (Array.isArray(interests)) {
            setInterestsScratch(interests.filter((item): item is string => typeof item === "string"));
          }
        }
      }
      // A definite validation/intent conflict did not commit this operation.
      // Drop its key so a corrected payload uses a fresh id. When the state
      // could not be fetched, keep the key for a safe retry of the same intent.
      if (latest && latest.revision === state.revision && err instanceof ApiError &&
          (err.status === 400 || err.status === 409)) {
        pendingOperationIdsRef.current.delete(operationKey);
      }
      setPhase("step");
      const msg = err instanceof ApiError
        ? (err.status === 409
          ? "Your onboarding changed in another session. The latest server progress has been loaded."
          : err.status === 503
            ? "Onboarding updates are temporarily unavailable. Your entries are preserved in this window."
            : `Could not save (${err.status}). Please try again.`)
        : "Network error. Your progress was not replayed automatically.";
      toast({ title: "Save failed", description: msg, variant: "destructive" });
    }
  }, [state, toast]);

  // ----- Render -----------------------------------------------------------
  // The server checkpoint is authoritative. Even if a completion callback or
  // an effect update is still pending, a fetched done state must not look like
  // an endless loading state.
  const isComplete = phase === "done" || state?.currentStep === "done";
  if (phase === "loading" && !isComplete) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    const needsAuth = errorStatus === 401 || Boolean(auth?.isGuest);
    return (
      <div className="max-w-md mx-auto px-4 py-12 text-center space-y-4">
        <p className="text-sm text-muted-foreground">{error}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {needsAuth && auth?.openSignIn && (
            <Button onClick={() => auth.openSignIn?.()}>Sign in</Button>
          )}
          {needsAuth && auth?.openSignUp && (
            <Button variant="outline" onClick={() => auth.openSignUp?.()}>Create account</Button>
          )}
          {!auth?.isGuest && (
            <Button
              variant={needsAuth ? "outline" : "default"}
              onClick={() => {
                setError(null);
                setErrorStatus(null);
                setPhase("loading");
                setRetryNonce((n) => n + 1);
              }}
            >
              Retry
            </Button>
          )}
          <Button variant="ghost" onClick={() => setLocation("/")}>Back to Home Feed</Button>
        </div>
      </div>
    );
  }

  if (!state) {
    return <p role="status">Onboarding state is unavailable.</p>;
  }

  if (isComplete) {
    return (
      <div className="max-w-md mx-auto px-4 py-12 text-center space-y-4" role="status">
        <CheckCircle2 className="h-10 w-10 mx-auto text-emerald-500" aria-hidden />
        <h2 className="text-2xl font-bold">Onboarding complete</h2>
        <p className="text-sm text-muted-foreground">
          Your profile and community preferences are saved. You can continue to MindSpool.
        </p>
        <Button onClick={() => setLocation("/")}>Go to home</Button>
      </div>
    );
  }

  const displayedStep = viewStep ?? state.currentStep;
  const currentIndex = STEP_INDEX[displayedStep];
  const isReviewing = viewStep !== null && displayedStep !== state.currentStep;
  const reviewPhase: Phase = isReviewing ? "review" : phase;
  const progress = ((currentIndex + 1) / STEP_ORDER.length) * 100;

  const goBack = () => {
    if (currentIndex > 0) setViewStep(STEP_ORDER[currentIndex - 1]);
  };
  const goForward = (nextStep: OnboardingStep, scratch?: Record<string, unknown>) => {
    if (isReviewing) {
      // Never attempt a backward/forward server transition while reviewing.
      // Return to the saved checkpoint when the local review reaches it.
      setViewStep(nextStep === state.currentStep ? null : nextStep);
      return;
    }
    return advance(nextStep, scratch);
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      {/* Stepper */}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs">
          {STEP_ORDER.map((step, i) => {
            const meta = STEP_META[step];
            const Icon = meta.icon;
            const isCurrent = i === currentIndex;
            const isDone = i < currentIndex;
            return (
              <div key={step} className={cn(
                "flex flex-col items-center gap-1 transition-all",
                (isCurrent || isDone) ? "text-violet-600 dark:text-violet-400" : "text-muted-foreground",
              )}>
                <div className={cn(
                  "h-9 w-9 rounded-full flex items-center justify-center border-2",
                  isCurrent && "border-violet-500 bg-violet-50 dark:bg-violet-950/30",
                  isDone && "border-violet-500 bg-violet-500 text-white",
                  !isCurrent && !isDone && "border-border",
                )}>
                  {isDone ? <CheckCircle2 className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                </div>
                <span className={cn(isCurrent && "font-medium")}>{meta.label}</span>
              </div>
            );
          })}
        </div>
        <Progress value={progress} className="h-1" />
      </div>

      {/* Step body */}
      {displayedStep === "profile" && (
        <ProfileStep
          scratch={profileScratch}
          setScratch={setProfileScratch}
          phase={reviewPhase}
          onBack={isReviewing ? undefined : onSkip}
          onNext={() => goForward("interests", profileScratch)}
        />
      )}

      {displayedStep === "interests" && (
        <InterestsStep
          scratch={interestsScratch}
          setScratch={setInterestsScratch}
          phase={reviewPhase}
          onBack={goBack}
          onNext={() => goForward("personality", { interests: interestsScratch })}
        />
      )}

      {displayedStep === "personality" && (
        <PersonalityStep
          phase={reviewPhase}
          onBack={goBack}
          onNext={() => goForward("experts")}
        />
      )}

      {displayedStep === "experts" && (
        <ExpertsStep
          scratch={expertScratch}
          setScratch={setExpertScratch}
          phase={reviewPhase}
          onBack={goBack}
          onNext={async () => {
            if (isReviewing) {
              goForward("done");
              return;
            }
            if (expertScratch) {
              try {
                const application = await expertsApi.submit(expertScratch);
                if (application.status === "draft") {
                  try {
                    await expertsApi.submitForReview(application.id);
                  } catch (submitError) {
                    // Verify an uncertain response before allowing the flow
                    // to continue; never assume a failed request was committed.
                    const latest = await expertsApi.me();
                    if (!latest || (latest.credentialStatus !== "pending_review" && latest.credentialStatus !== "verified")) {
                      throw submitError;
                    }
                  }
                } else if (application.status !== "pending_review" && application.status !== "verified") {
                  throw new Error("The expert application is not ready for review.");
                }
              } catch (err) {
                toast({
                  title: "Expert application not submitted",
                  description: err instanceof Error ? err.message : "Please retry. Your onboarding progress has not been advanced.",
                  variant: "destructive",
                });
                return;
              }
            }
            await advance("done");
          }}
        />
      )}
    </div>
  );
}

// ===========================================================================
// Step components (same file to keep the flow cohesive)
// ===========================================================================

interface ProfileStepProps {
  scratch: { displayName: string; bio: string };
  setScratch: (s: { displayName: string; bio: string }) => void;
  phase: Phase;
  onBack?: () => void;
  onNext: () => void;
}

function ProfileStep({ scratch, setScratch, phase, onBack, onNext }: ProfileStepProps) {
  const valid = scratch.displayName.trim().length >= 2;
  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h2 className="text-xl font-bold">Set up your profile</h2>
        <p className="text-sm text-muted-foreground">
          This is how you'll appear to others in the community.
        </p>
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="font-medium">Display name *</span>
            <input
              type="text"
              value={scratch.displayName}
              onChange={(e) => setScratch({ ...scratch, displayName: e.target.value })}
              placeholder="e.g. Ada Lovelace"
              maxLength={100}
              className="mt-1 w-full px-3 py-2 rounded-md border border-border bg-background"
              disabled={phase === "submitting" || phase === "review"}
            />
          </label>
          <label className="block text-sm">
            <span className="font-medium">Bio</span>
            <textarea
              value={scratch.bio}
              onChange={(e) => setScratch({ ...scratch, bio: e.target.value })}
              placeholder="A short intro about you..."
              maxLength={2000}
              rows={3}
              className="mt-1 w-full px-3 py-2 rounded-md border border-border bg-background"
              disabled={phase === "submitting" || phase === "review"}
            />
          </label>
        </div>
        <StepFooter
          phase={phase}
          onBack={onBack}
          backLabel="Skip for now"
          onNext={onNext}
          nextLabel={phase === "review" ? "Continue" : "Next"}
          nextDisabled={!valid}
        />
      </CardContent>
    </Card>
  );
}

const SUGGESTED_INTERESTS = [
  "Neuroscience", "Philosophy", "Software", "Mathematics", "Physics",
  "History", "Literature", "Economics", "Psychology", "Biology",
  "Chemistry", "Linguistics", "Sociology", "Art", "Music",
];

interface InterestsStepProps {
  scratch: string[];
  setScratch: (s: string[]) => void;
  phase: Phase;
  onBack?: () => void;
  onNext: () => void;
}

function InterestsStep({ scratch, setScratch, phase, onBack, onNext }: InterestsStepProps) {
  const toggle = (interest: string) => {
    if (scratch.includes(interest)) {
      setScratch(scratch.filter((i) => i !== interest));
    } else {
      setScratch([...scratch, interest]);
    }
  };
  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h2 className="text-xl font-bold">What are you curious about?</h2>
        <p className="text-sm text-muted-foreground">
          Choose a few interests you want to explore. We'll use them to suggest
          relevant Circles and people. You can change these later; Circle membership
          is managed separately in Circles.
        </p>
        <div className="flex flex-wrap gap-2">
          {SUGGESTED_INTERESTS.map((interest) => {
            const active = scratch.includes(interest);
            return (
              <button
                key={interest}
                type="button"
                onClick={() => toggle(interest)}
                disabled={phase === "submitting" || phase === "review"}
                className={cn(
                  "px-3 py-1.5 rounded-full text-sm border-2 transition-all",
                  active
                    ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300"
                    : "border-border hover:border-violet-300",
                )}
              >
                {interest}
              </button>
            );
          })}
        </div>
        <StepFooter
          phase={phase}
          onBack={onBack}
          onNext={onNext}
          nextLabel={phase === "review" ? "Continue" : scratch.length === 0 ? "Skip" : `Next (${scratch.length} selected)`}
        />
      </CardContent>
    </Card>
  );
}

interface PersonalityStepProps {
  phase: Phase;
  onBack?: () => void;
  onNext: () => void;
}

function PersonalityStep({ phase, onBack, onNext }: PersonalityStepProps) {
  const [hasResult, setHasResult] = useState<boolean | null>(null);
  const [, setLocation] = useLocation();

  useEffect(() => {
    personalityApi.get().then((r) => setHasResult(r !== null)).catch(() => setHasResult(false));
  }, []);

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h2 className="text-xl font-bold">Take the personality test</h2>
        <p className="text-sm text-muted-foreground">
          The BFI-10 takes about 1 minute and helps us match you with mentors
          and content. You can take it now or skip and come back later.
        </p>
        {hasResult === true && (
          <div className="p-3 rounded-md bg-emerald-50 dark:bg-emerald-950/30 text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            You've already taken the test. You can retake it anytime.
          </div>
        )}
        <Button
          variant="outline"
          className="w-full"
          disabled={phase === "submitting" || phase === "review"}
          onClick={() => setLocation("/personality-test")}
        >
          <Brain className="h-4 w-4 mr-2" />
          {hasResult ? "Retake test" : "Take test"}
        </Button>
        <StepFooter
          phase={phase}
          onBack={onBack}
          onNext={onNext}
          nextLabel={phase === "review" ? "Continue" : hasResult ? "Next" : "Skip for now"}
        />
      </CardContent>
    </Card>
  );
}

interface ExpertsStepProps {
  scratch: ExpertApplicationInput | null;
  setScratch: (s: ExpertApplicationInput | null) => void;
  phase: Phase;
  onBack?: () => void;
  onNext: () => void;
}

function ExpertsStep({ scratch, setScratch, phase, onBack, onNext }: ExpertsStepProps) {
  const [enabled, setEnabled] = useState(false);

  const update = (patch: Partial<ExpertApplicationInput>) => {
    const base: ExpertApplicationInput = scratch ?? {
      displayName: "",
      expertise: "",
      credentials: {},
    };
    setScratch({ ...base, ...patch });
  };

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <h2 className="text-xl font-bold">Apply to the expert directory</h2>
        <p className="text-sm text-muted-foreground">
          If you have professional credentials (ORCID, license, etc.), you can
          apply to be listed in our expert directory and mentor others.
          This step is optional.
        </p>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={phase === "submitting" || phase === "review"}
          />
          <span className="text-sm">I want to apply as an expert</span>
        </label>

        {enabled && (
          <div className="space-y-3 pt-2">
            <label className="block text-sm">
              <span className="font-medium">Display name *</span>
              <input
                type="text"
                value={scratch?.displayName ?? ""}
                onChange={(e) => update({ displayName: e.target.value })}
                maxLength={100}
                className="mt-1 w-full px-3 py-2 rounded-md border border-border bg-background"
                disabled={phase === "submitting" || phase === "review"}
              />
            </label>
            <label className="block text-sm">
              <span className="font-medium">Area of expertise *</span>
              <input
                type="text"
                value={scratch?.expertise ?? ""}
                onChange={(e) => update({ expertise: e.target.value })}
                placeholder="e.g. Cardiology"
                maxLength={100}
                className="mt-1 w-full px-3 py-2 rounded-md border border-border bg-background"
                disabled={phase === "submitting" || phase === "review"}
              />
            </label>
            <label className="block text-sm">
              <span className="font-medium">ORCID (optional)</span>
              <input
                type="text"
                value={(scratch?.credentials as { orcid?: string })?.orcid ?? ""}
                onChange={(e) => update({ credentials: { ...scratch?.credentials, orcid: e.target.value } })}
                placeholder="0000-0001-2345-6789"
                className="mt-1 w-full px-3 py-2 rounded-md border border-border bg-background"
                disabled={phase === "submitting" || phase === "review"}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              Your application enters a human review queue. We'll notify you
              when it's approved.
            </p>
          </div>
        )}

        <StepFooter
          phase={phase}
          onBack={onBack}
          onNext={onNext}
          nextLabel={phase === "review" ? "Return to saved progress" : "Finish"}
          nextDisabled={phase !== "review" && enabled && (!scratch?.displayName.trim() || !scratch?.expertise.trim())}
        />
      </CardContent>
    </Card>
  );
}

interface StepFooterProps {
  phase: Phase;
  onBack?: () => void;
  onNext: () => void;
  backLabel?: string;
  nextLabel?: string;
  nextDisabled?: boolean;
}

function StepFooter({ phase, onBack, onNext, backLabel = "Back", nextLabel = "Next", nextDisabled }: StepFooterProps) {
  const submitting = phase === "submitting";
  return (
    <div className="flex gap-2 pt-2">
      {onBack && (
        <Button variant="ghost" onClick={onBack} disabled={submitting}>
          <ArrowLeft className="h-4 w-4 mr-1" /> {backLabel}
        </Button>
      )}
      <Button onClick={onNext} disabled={submitting || nextDisabled} className="ml-auto">
        {submitting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-1" />}
        {nextLabel}
      </Button>
    </div>
  );
}

export default OnboardingFlow;
