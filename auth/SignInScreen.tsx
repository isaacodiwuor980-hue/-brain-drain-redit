import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ArrowLeft,
  BrainCircuit,
  ChevronRight,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  UserRound,
  Waypoints,
} from "lucide-react";
import { emailError } from "@/lib/signup-validation";

interface SignInScreenProps {
  signingIn: boolean;
  onGoogleSignIn: () => Promise<void>;
  onEmailSignIn: (email: string, password: string) => Promise<void>;
  onCreateAccount: () => void;
  onContinueAsGuest: () => Promise<void>;
  onPasswordReset: (email: string) => Promise<void>;
  onBackToFeed?: () => void;
}

function GoogleMark() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

/**
 * Startup / sign-in screen.
 *
 * Layout follows the reference flow (language row, product mark, one primary
 * action, outlined secondary action, guest escape hatch, legal footer) while
 * keeping MindSpool's own identity and palette. No Meta marks, wordmark or
 * brand colour are used: an app that is indistinguishable from another
 * product's login is a phishing pattern, not a design choice.
 */
export function SignInScreen({
  signingIn,
  onGoogleSignIn,
  onEmailSignIn,
  onCreateAccount,
  onContinueAsGuest,
  onPasswordReset,
  onBackToFeed,
}: SignInScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [emailIssue, setEmailIssue] = useState<string | null>(null);
  const [passwordIssue, setPasswordIssue] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const busy = submitting || signingIn;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const nextEmailIssue = emailError(email);
    const nextPasswordIssue = password ? null : "Enter your password.";
    setEmailIssue(nextEmailIssue);
    setPasswordIssue(nextPasswordIssue);
    setFormError(null);
    if (nextEmailIssue || nextPasswordIssue) return;

    setSubmitting(true);
    try {
      await onEmailSignIn(email, password);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not sign in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    const nextEmailIssue = emailError(email);
    setEmailIssue(nextEmailIssue);
    setFormError(null);
    if (nextEmailIssue) return;
    await onPasswordReset(email);
  };

  return (
    <div className="min-h-screen w-full bg-background text-foreground">
      <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col lg:flex-row">
        {/* Desktop brand panel. Hidden on phones, where the mark sits inline. */}
        <aside className="hidden flex-col justify-center gap-8 px-12 lg:flex lg:w-1/2">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <BrainCircuit className="h-7 w-7" aria-hidden="true" />
            </div>
            <span className="text-xl font-bold tracking-tight">MindSpool</span>
          </div>
          <div className="space-y-4">
            <h1 className="text-4xl font-bold leading-tight">A social intelligence network.</h1>
            <p className="max-w-md text-base leading-relaxed text-muted-foreground">
              Share ideas, ask better questions, and turn good conversation into knowledge you can
              actually reuse.
            </p>
          </div>
          <ul className="space-y-3 text-sm text-muted-foreground">
            <li className="flex items-start gap-3">
              <Waypoints className="mt-0.5 h-4 w-4 text-primary" aria-hidden="true" />
              Build brains from the threads you care about.
            </li>
            <li className="flex items-start gap-3">
              <UsersGlyph />
              Join Circles where the discussion stays on topic.
            </li>
            <li className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 h-4 w-4 text-primary" aria-hidden="true" />
              Your drafts stay on this device until you choose to sync.
            </li>
          </ul>
        </aside>

        <main className="flex w-full flex-col lg:w-1/2">
          <header className="flex items-center justify-between px-5 pt-5 text-xs text-muted-foreground">
            {onBackToFeed ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onBackToFeed}
                className="-ml-2 h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Back to Home Feed
              </Button>
            ) : (
              <span className="flex items-center gap-2 font-semibold text-foreground lg:hidden">
                <BrainCircuit className="h-5 w-5 text-primary" aria-hidden="true" />
                MindSpool
              </span>
            )}
            <span className="ml-auto">English (US)</span>
          </header>

          <div className="flex flex-1 flex-col justify-center px-5 py-8">
            <div className="mx-auto w-full max-w-[400px]">
              <div className="mb-6 flex flex-col items-center gap-3 lg:hidden">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <BrainCircuit className="h-8 w-8" aria-hidden="true" />
                </div>
              </div>

              <h1 className="text-2xl font-bold tracking-tight">Log in to MindSpool</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Use the email address you signed up with.
              </p>

              <form onSubmit={handleSubmit} className="mt-6 space-y-3" noValidate>
                <div className="space-y-1.5">
                  <Label htmlFor="signin-email" className="text-xs font-medium">
                    Email
                  </Label>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="signin-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="h-11 rounded-xl pl-9"
                      aria-invalid={Boolean(emailIssue) || undefined}
                      aria-describedby={emailIssue ? "signin-email-error" : undefined}
                      disabled={busy}
                    />
                  </div>
                  {emailIssue ? (
                    <p id="signin-email-error" role="alert" className="text-xs text-destructive">
                      {emailIssue}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="signin-password" className="text-xs font-medium">
                    Password
                  </Label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="signin-password"
                      type="password"
                      autoComplete="current-password"
                      placeholder="Your password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="h-11 rounded-xl pl-9"
                      aria-invalid={Boolean(passwordIssue) || undefined}
                      aria-describedby={passwordIssue ? "signin-password-error" : undefined}
                      disabled={busy}
                    />
                  </div>
                  {passwordIssue ? (
                    <p id="signin-password-error" role="alert" className="text-xs text-destructive">
                      {passwordIssue}
                    </p>
                  ) : null}
                </div>

                {formError ? (
                  <p
                    role="alert"
                    className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {formError}
                  </p>
                ) : null}

                <Button
                  type="submit"
                  disabled={busy}
                  className="mt-1 h-11 w-full rounded-xl text-[15px]"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                  {busy ? "Logging in…" : "Log in"}
                </Button>
              </form>

              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => void handleReset()}
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
                  disabled={busy}
                >
                  Forgot password?
                </button>
              </div>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs text-muted-foreground">or</span>
                <div className="h-px flex-1 bg-border" />
              </div>

              <div className="space-y-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void onGoogleSignIn()}
                  disabled={busy}
                  className="h-11 w-full gap-2 rounded-xl"
                >
                  <GoogleMark />
                  Continue with Google
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  onClick={onCreateAccount}
                  disabled={busy}
                  className="h-11 w-full gap-1 rounded-xl border-primary/40 text-[15px] font-semibold text-primary"
                >
                  Create new account
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void onContinueAsGuest()}
                  disabled={busy}
                  className="h-11 w-full gap-2 rounded-xl text-muted-foreground"
                >
                  <UserRound className="h-4 w-4" aria-hidden="true" />
                  Continue as guest
                </Button>

                <p className="px-2 text-center text-xs leading-relaxed text-muted-foreground">
                  Guest mode keeps everything on this device. You can sign in later to sync, but
                  nothing is guaranteed to transfer.
                </p>
              </div>
            </div>
          </div>

          <footer className="border-t border-border/60 px-5 py-4">
            <div className="mx-auto flex w-full max-w-[400px] flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span>MindSpool</span>
              <a className="hover:text-foreground hover:underline" href="/terms-of-service.html">
                Terms
              </a>
              <a className="hover:text-foreground hover:underline" href="/privacy-policy.html">
                Privacy
              </a>
              <span className="w-full text-center sm:w-auto">A social intelligence network</span>
            </div>
          </footer>
        </main>
      </div>
    </div>
  );
}

function UsersGlyph() {
  return (
    <svg
      className="mt-0.5 h-4 w-4 text-primary"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}
