import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ArrowLeft, Eye, EyeOff, Loader2, Lock, Mail, Phone, X } from "lucide-react";
import {
  ageInYears,
  birthdayError,
  emailError,
  nameError,
  normalizeEmail,
  normalizePhone,
  passwordError,
  phoneError,
} from "@/lib/signup-validation";

export interface SignupWizardInput {
  firstName: string;
  lastName: string;
  /** ISO `YYYY-MM-DD`. */
  birthday: string;
  gender?: string;
  genderVisibility: "public" | "only_me";
  email: string;
  password: string;
  phone?: string;
}

export interface SignupWizardResult {
  needsEmailConfirmation: boolean;
}

interface SignupWizardProps {
  signingIn: boolean;
  onCancel: () => void;
  onSignUp: (input: SignupWizardInput) => Promise<SignupWizardResult>;
  onResendConfirmation?: (email: string) => Promise<void>;
}

type Step = "name" | "birthday" | "gender" | "contact" | "consent" | "done";

const STEP_ORDER: Exclude<Step, "done">[] = ["name", "birthday", "gender", "contact", "consent"];

const GENDER_OPTIONS = [
  { value: "Female", label: "Female" },
  { value: "Male", label: "Male" },
] as const;

interface FieldErrors {
  firstName?: string;
  lastName?: string;
  birthday?: string;
  gender?: string;
  email?: string;
  password?: string;
  phone?: string;
}

/**
 * Account-creation wizard.
 *
 * Structure mirrors the reference flow — one decision per screen, a single
 * primary action, an explicit escape hatch — but every step writes to
 * something this product actually has: Supabase email/password credentials and
 * `personal_details` jsonb. There is no SMS step because MindSpool has no SMS
 * provider; the number is collected as an optional, unverified contact field.
 *
 * The wizard intentionally does NOT duplicate `OnboardingFlow` (interests,
 * personality, experts). That machine owns everything after authentication.
 */
export function SignupWizard({ signingIn, onCancel, onSignUp, onResendConfirmation }: SignupWizardProps) {
  const [resend, setResend] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [step, setStep] = useState<Step>("name");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [birthday, setBirthday] = useState("");
  const [genderChoice, setGenderChoice] = useState<"Female" | "Male" | "custom" | "">("");
  const [customGender, setCustomGender] = useState("");
  const [genderVisibility, setGenderVisibility] = useState<"public" | "only_me">("only_me");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [phone, setPhone] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [needsEmailConfirmation, setNeedsEmailConfirmation] = useState(false);

  const busy = submitting || signingIn;
  const stepIndex = STEP_ORDER.indexOf(step === "done" ? "consent" : step);
  const progress = step === "done" ? 100 : Math.round(((stepIndex + 1) / STEP_ORDER.length) * 100);

  const resolvedGender = useMemo(() => {
    if (genderChoice === "custom") return customGender.trim() || undefined;
    return genderChoice || undefined;
  }, [genderChoice, customGender]);

  const goBack = () => {
    setSubmitError(null);
    if (stepIndex <= 0) {
      onCancel();
      return;
    }
    setStep(STEP_ORDER[stepIndex - 1]);
  };

  const validateCurrentStep = (): boolean => {
    const next: FieldErrors = {};
    if (step === "name") {
      const firstIssue = nameError(firstName, "first name");
      const lastIssue = nameError(lastName, "last name");
      if (firstIssue) next.firstName = firstIssue;
      if (lastIssue) next.lastName = lastIssue;
    }
    if (step === "birthday") {
      const issue = birthdayError(birthday);
      if (issue) next.birthday = issue;
    }
    if (step === "gender") {
      if (!genderChoice) next.gender = "Choose an option to continue.";
      else if (genderChoice === "custom" && !customGender.trim()) {
        next.gender = "Enter how you describe your gender, or choose another option.";
      }
    }
    if (step === "contact") {
      const emailIssue = emailError(email);
      const passwordIssue = passwordError(password);
      const phoneIssue = phoneError(phone);
      if (emailIssue) next.email = emailIssue;
      if (passwordIssue) next.password = passwordIssue;
      if (phoneIssue) next.phone = phoneIssue;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleNext = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    if (step === "done") return;
    setSubmitError(null);

    if (!validateCurrentStep()) return;

    if (step !== "consent") {
      setStep(STEP_ORDER[stepIndex + 1]);
      return;
    }

    if (!agreed) {
      setSubmitError("Agree to the Terms of Service and Privacy Policy to continue.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await onSignUp({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        birthday,
        gender: resolvedGender,
        genderVisibility,
        email: normalizeEmail(email),
        password,
        phone: normalizePhone(phone) ?? undefined,
      });
      setNeedsEmailConfirmation(result.needsEmailConfirmation);
      setStep("done");
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "Could not create your account. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full flex-col bg-background text-foreground">
      <header className="sticky top-0 z-10 border-b border-border/60 bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[440px] items-center gap-3 px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={goBack}
            aria-label={
              step === "done"
                ? "Close"
                : stepIndex === 0
                  ? "Close and return to log in"
                  : "Previous step"
            }
            className="h-9 w-9 rounded-full"
          >
            {stepIndex === 0 ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            )}
          </Button>
          <div className="flex-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${progress}%` }}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                aria-label="Sign-up progress"
              />
            </div>
          </div>
          <span className="w-14 text-right text-[11px] font-medium text-muted-foreground">
            {step === "done" ? "Done" : `Step ${stepIndex + 1} of ${STEP_ORDER.length}`}
          </span>
        </div>
      </header>

      <main className="flex flex-1 justify-center px-4 pb-8 pt-6">
        <div className="w-full max-w-[440px]">
          {step === "name" ? (
            <form onSubmit={handleNext} noValidate>
              <StepHeading
                title="What's your name?"
                description="Enter the name you use in real life. It can be changed later."
              />
              <div className="mt-6 grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="signup-first-name" className="text-xs font-medium">
                    First name
                  </Label>
                  <Input
                    id="signup-first-name"
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(event) => setFirstName(event.target.value)}
                    className="h-11 rounded-xl"
                    aria-invalid={Boolean(errors.firstName) || undefined}
                    aria-describedby={errors.firstName ? "signup-first-name-error" : undefined}
                    disabled={busy}
                    autoFocus
                  />
                  {errors.firstName ? (
                    <p
                      id="signup-first-name-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {errors.firstName}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="signup-last-name" className="text-xs font-medium">
                    Last name
                  </Label>
                  <Input
                    id="signup-last-name"
                    autoComplete="family-name"
                    value={lastName}
                    onChange={(event) => setLastName(event.target.value)}
                    className="h-11 rounded-xl"
                    aria-invalid={Boolean(errors.lastName) || undefined}
                    aria-describedby={errors.lastName ? "signup-last-name-error" : undefined}
                    disabled={busy}
                  />
                  {errors.lastName ? (
                    <p
                      id="signup-last-name-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {errors.lastName}
                    </p>
                  ) : null}
                </div>
              </div>
              <StepFooter busy={busy} label="Next" hint="You can change this later." />
              <BackToLogin onCancel={onCancel} disabled={busy} />
            </form>
          ) : null}

          {step === "birthday" ? (
            <form onSubmit={handleNext} noValidate>
              <StepHeading
                title="What's your birthday?"
                description="You must be at least 13 to create an account. You can make this private later."
              />
              <div className="mt-6 space-y-1.5">
                <Label htmlFor="signup-birthday" className="text-xs font-medium">
                  Birthday
                </Label>
                <Input
                  id="signup-birthday"
                  type="date"
                  value={birthday}
                  max={new Date().toISOString().slice(0, 10)}
                  min="1900-01-01"
                  onChange={(event) => setBirthday(event.target.value)}
                  className="h-11 rounded-xl"
                  aria-invalid={Boolean(errors.birthday) || undefined}
                  aria-describedby={errors.birthday ? "signup-birthday-error" : undefined}
                  disabled={busy}
                  autoFocus
                />
                {errors.birthday ? (
                  <p id="signup-birthday-error" role="alert" className="text-xs text-destructive">
                    {errors.birthday}
                  </p>
                ) : birthday && !errors.birthday ? (
                  <p className="text-xs text-muted-foreground">
                    That makes you {ageInYears(birthday) ?? 0} years old.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">Day, month and year.</p>
                )}
              </div>
              <StepFooter busy={busy} label="Next" hint="Your birthday is not shown publicly." />
              <BackToLogin onCancel={onCancel} disabled={busy} />
            </form>
          ) : null}

          {step === "gender" ? (
            <form onSubmit={handleNext} noValidate>
              <StepHeading
                title="What's your gender?"
                description="You can change this later, and choose who sees it."
              />
              <div className="mt-6 space-y-2" role="radiogroup" aria-label="Gender">
                {GENDER_OPTIONS.map((option) => (
                  <ChoiceRow
                    key={option.value}
                    label={option.label}
                    selected={genderChoice === option.value}
                    onSelect={() => setGenderChoice(option.value)}
                  />
                ))}
                <ChoiceRow
                  label="More options"
                  description="Choose another gender, or prefer not to say."
                  selected={genderChoice === "custom"}
                  onSelect={() => setGenderChoice("custom")}
                />

                {genderChoice === "custom" ? (
                  <Input
                    value={customGender}
                    onChange={(event) => setCustomGender(event.target.value)}
                    placeholder="Gender (optional)"
                    className="h-11 rounded-xl"
                    aria-label="How you describe your gender"
                    maxLength={40}
                    disabled={busy}
                  />
                ) : null}

                {errors.gender ? (
                  <p role="alert" className="text-xs text-destructive">
                    {errors.gender}
                  </p>
                ) : null}
              </div>

              <div className="mt-6 space-y-1.5">
                <Label htmlFor="signup-gender-visibility" className="text-xs font-medium">
                  Who can see your gender?
                </Label>
                <Select
                  value={genderVisibility}
                  onValueChange={(value) => setGenderVisibility(value as "public" | "only_me")}
                  disabled={busy}
                >
                  <SelectTrigger id="signup-gender-visibility" className="h-11 rounded-xl">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public</SelectItem>
                    <SelectItem value="only_me">Only me</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  MindSpool has no friends list, so the honest options are public or only you.
                </p>
              </div>

              <StepFooter busy={busy} label="Next" hint="You can change this later." />
              <BackToLogin onCancel={onCancel} disabled={busy} />
            </form>
          ) : null}

          {step === "contact" ? (
            <form onSubmit={handleNext} noValidate>
              <StepHeading
                title="Create your credentials"
                description="This is how you will log in. Your email is never shown on your profile."
              />
              <div className="mt-6 space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="signup-email" className="text-xs font-medium">
                    Email
                  </Label>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="signup-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="h-11 rounded-xl pl-9"
                      aria-invalid={Boolean(errors.email) || undefined}
                      aria-describedby={errors.email ? "signup-email-error" : undefined}
                      disabled={busy}
                      autoFocus
                    />
                  </div>
                  {errors.email ? (
                    <p id="signup-email-error" role="alert" className="text-xs text-destructive">
                      {errors.email}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="signup-password" className="text-xs font-medium">
                    Password
                  </Label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="signup-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="h-11 rounded-xl pl-9 pr-11"
                      placeholder="At least 8 characters"
                      aria-invalid={Boolean(errors.password) || undefined}
                      aria-describedby={errors.password ? "signup-password-error" : undefined}
                      disabled={busy}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((current) => !current)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-muted-foreground hover:text-foreground"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      aria-pressed={showPassword}
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {errors.password ? (
                    <p id="signup-password-error" role="alert" className="text-xs text-destructive">
                      {errors.password}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="signup-phone" className="text-xs font-medium">
                    Mobile number{" "}
                    <span className="font-normal text-muted-foreground">(optional)</span>
                  </Label>
                  <div className="relative">
                    <Phone
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="signup-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={phone}
                      onChange={(event) => setPhone(event.target.value)}
                      className="h-11 rounded-xl pl-9"
                      placeholder="+254 700 000 000"
                      aria-invalid={Boolean(errors.phone) || undefined}
                      aria-describedby={errors.phone ? "signup-phone-error" : "signup-phone-hint"}
                      disabled={busy}
                    />
                  </div>
                  {errors.phone ? (
                    <p id="signup-phone-error" role="alert" className="text-xs text-destructive">
                      {errors.phone}
                    </p>
                  ) : (
                    <p id="signup-phone-hint" className="text-xs text-muted-foreground">
                      Only you can see this. It is stored unverified: MindSpool does not send SMS
                      codes yet.
                    </p>
                  )}
                </div>
              </div>

              <StepFooter busy={busy} label="Next" hint="Password must be at least 8 characters." />
              <BackToLogin onCancel={onCancel} disabled={busy} />
            </form>
          ) : null}

          {step === "consent" ? (
            <form onSubmit={handleNext} noValidate>
              <StepHeading
                title="Agree to the terms"
                description="These are the rules for using MindSpool. You can read them in full before you agree."
              />
              <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
                <p>
                  By creating an account you agree to the{" "}
                  <a
                    className="font-medium text-primary underline-offset-4 hover:underline"
                    href="/terms-of-service.html"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Terms of Service
                  </a>{" "}
                  and the{" "}
                  <a
                    className="font-medium text-primary underline-offset-4 hover:underline"
                    href="/privacy-policy.html"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Privacy Policy
                  </a>
                  .
                </p>
                <p>
                  People who use MindSpool may upload contact information. Your email and phone
                  number are never shown on your profile.
                </p>
                <label className="flex items-start gap-3 rounded-xl border border-border p-3">
                  <Checkbox
                    checked={agreed}
                    onCheckedChange={(value) => setAgreed(value === true)}
                    disabled={busy}
                    className="mt-0.5"
                    aria-describedby="signup-consent-description"
                  />
                  <span id="signup-consent-description" className="text-xs text-muted-foreground">
                    I agree to the Terms of Service and Privacy Policy, and I am at least 13 years
                    old.
                  </span>
                </label>

                {submitError ? (
                  <p
                    role="alert"
                    className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {submitError}
                  </p>
                ) : null}
              </div>

              <div className="mt-6 space-y-3">
                <Button
                  type="submit"
                  disabled={busy || !agreed}
                  className="h-11 w-full rounded-xl text-[15px]"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                  {busy ? "Creating account…" : "I agree"}
                </Button>
                <p className="text-center text-xs text-muted-foreground">
                  You stay in control of what is public. Nothing is posted for you.
                </p>
              </div>
              <BackToLogin onCancel={onCancel} disabled={busy} />
            </form>
          ) : null}

          {step === "done" ? (
            <div className="pt-4">
              <StepHeading
                title={needsEmailConfirmation ? "Confirm your email" : "You're all set"}
                description={
                  needsEmailConfirmation
                    ? `We sent a confirmation link to ${normalizeEmail(email)}. Open it, then log in.`
                    : "Your account is ready. Taking you to your feed…"
                }
              />
              <div className="mt-6 rounded-xl border border-border bg-muted/20 p-4 text-sm text-muted-foreground">
                {needsEmailConfirmation ? (
                  <div className="space-y-2">
                    <p>
                      Your name, birthday and optional contact details are saved on this device and
                      will be added to your profile the first time you log in.
                    </p>
                    <p>No email? Check spam. If you already have an account, log in or reset your password.</p>
                    {onResendConfirmation ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={resend === "sending" || resend === "sent"}
                        onClick={() => {
                          setResend("sending");
                          onResendConfirmation(normalizeEmail(email)).then(
                            () => setResend("sent"),
                            () => setResend("failed"),
                          );
                        }}
                      >
                        {resend === "sent" ? "Email sent again" : resend === "sending" ? "Sending…" : "Resend email"}
                      </Button>
                    ) : null}
                    {resend === "failed" ? (
                      <p role="alert" className="text-destructive">Could not resend yet. Wait a minute and try again.</p>
                    ) : null}
                  </div>
                ) : (
                  <p>
                    Next you can pick interests, take the personality check, and follow experts.
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant={needsEmailConfirmation ? "default" : "outline"}
                onClick={onCancel}
                className="mt-6 h-11 w-full rounded-xl"
              >
                {needsEmailConfirmation ? "Back to log in" : "Continue"}
              </Button>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function StepHeading({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
  );
}

function StepFooter({ busy, label, hint }: { busy: boolean; label: string; hint: string }) {
  return (
    <div className="mt-6 space-y-3">
      <Button type="submit" disabled={busy} className="h-11 w-full rounded-xl text-[15px]">
        {label}
      </Button>
      <p className="text-center text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function BackToLogin({ onCancel, disabled }: { onCancel: () => void; disabled: boolean }) {
  return (
    <p className="mt-6 text-center text-xs text-muted-foreground">
      Already have an account?{" "}
      <button
        type="button"
        onClick={onCancel}
        disabled={disabled}
        className="font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
      >
        Log in
      </button>
    </p>
  );
}

function ChoiceRow({
  label,
  description,
  selected,
  onSelect,
}: {
  label: string;
  description?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
        selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"
      }`}
    >
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          selected ? "border-primary" : "border-muted-foreground"
        }`}
        aria-hidden="true"
      >
        {selected ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
        ) : null}
      </span>
    </button>
  );
}
