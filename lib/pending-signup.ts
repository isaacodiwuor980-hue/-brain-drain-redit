/**
 * Durable hand-off for the account-creation wizard.
 *
 * When Supabase email confirmation is enabled, `signUpWithPassword` returns no
 * session, so the profile fields collected in the wizard cannot be written
 * immediately. We stash them locally, keyed by email, and apply them exactly
 * once when that same address first reaches an authenticated session.
 *
 * Safety rules:
 *  - the stash is only readable for the matching email address, so a different
 *    account signing in on the same device can never inherit someone else's
 *    birthday or phone number;
 *  - malformed entries are discarded rather than partially applied;
 *  - storage failures degrade silently (private mode, full quota).
 */
import type { UserProfile } from "./types";

export interface SignupPersonalFields {
  /** ISO `YYYY-MM-DD`, validated by lib/signup-validation before it gets here. */
  birthday: string;
  gender?: string;
  genderVisibility?: "public" | "only_me";
  /** Optional, unverified. Never described to the user as confirmed. */
  phone?: string;
}

export interface PendingSignup {
  email: string;
  displayName: string;
  fields: SignupPersonalFields;
  stashedAt: number;
}

const STORAGE_KEY = "mindspool-pending-signup";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function stashPendingSignup(pending: PendingSignup): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    /* storage is optional */
  }
}

export function readPendingSignup(email: string | null | undefined): PendingSignup | null {
  if (!email) return null;
  const store = storage();
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingSignup>;
    const fields = parsed.fields as Partial<SignupPersonalFields> | undefined;
    if (
      typeof parsed.email !== "string" ||
      typeof parsed.displayName !== "string" ||
      typeof fields?.birthday !== "string"
    ) {
      clearPendingSignup();
      return null;
    }
    // Never hand another account's draft to the current session.
    if (parsed.email.trim().toLowerCase() !== email.trim().toLowerCase()) return null;
    return {
      email: parsed.email,
      displayName: parsed.displayName,
      fields: {
        birthday: fields.birthday,
        gender: typeof fields.gender === "string" ? fields.gender : undefined,
        genderVisibility:
          fields.genderVisibility === "public" || fields.genderVisibility === "only_me"
            ? fields.genderVisibility
            : undefined,
        phone: typeof fields.phone === "string" ? fields.phone : undefined,
      },
      stashedAt: typeof parsed.stashedAt === "number" ? parsed.stashedAt : 0,
    };
  } catch {
    clearPendingSignup();
    return null;
  }
}

export function clearPendingSignup(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    /* storage is optional */
  }
}

/**
 * Builds the `/api/me/profile` PATCH for wizard-collected fields.
 *
 * `personal_details` is replaced wholesale by the server, so callers MUST pass
 * whatever the profile already holds. Sign-up writes into an empty document,
 * while the deferred email-confirmation path merges into the row it loaded.
 *
 * `fillMissingOnly` keeps any field the profile already has. The deferred path
 * uses it: a stashed draft may be retried on a later sign-in, and it must
 * never overwrite a birthday, gender, phone or audience the user has set in
 * the meantime.
 */
export interface SignupProfilePatchOptions {
  fillMissingOnly?: boolean;
  /** Profile display name, so a retry never reverts a name the user edited. */
  existingDisplayName?: string;
}

export function buildSignupProfilePatch(
  input: { displayName: string; fields: SignupPersonalFields },
  existingPersonalDetails: UserProfile["personalDetails"] = {},
  options: SignupProfilePatchOptions = {},
): Partial<UserProfile> {
  const fillMissingOnly = options.fillMissingOnly === true;
  const personalDetails: NonNullable<UserProfile["personalDetails"]> = {
    ...(existingPersonalDetails ?? {}),
  };
  if (!fillMissingOnly || !personalDetails.birthday) {
    personalDetails.birthday = input.fields.birthday;
  }
  if (input.fields.gender && (!fillMissingOnly || !personalDetails.gender)) {
    personalDetails.gender = input.fields.gender;
  }
  if (
    input.fields.genderVisibility &&
    (!fillMissingOnly || !personalDetails.visibility?.gender)
  ) {
    // Canonical key: the editor and the profile page read their audience from
    // `visibility[key]`. Writing the old standalone `genderVisibility` key here
    // is what made an "Only me" sign-up choice display as "Public" in Edit
    // profile — two keys for one decision (blueprint §4.1).
    personalDetails.visibility = {
      ...(personalDetails.visibility ?? {}),
      gender: input.fields.genderVisibility,
    };
  }
  if (input.fields.phone && (!fillMissingOnly || !personalDetails.phone)) {
    personalDetails.phone = input.fields.phone;
  }
  const existingName = options.existingDisplayName?.trim();
  return {
    displayName: fillMissingOnly && existingName ? existingName : input.displayName.trim(),
    personalDetails,
  };
}
