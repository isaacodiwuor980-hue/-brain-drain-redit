/**
 * Pure validation helpers for the account-creation wizard.
 *
 * Kept free of React and DOM so the wizard, the profile patch builder and the
 * tests all share one source of truth. Mirrors the rules the screenshots imply:
 * real name, a birthday that passes the minimum-age check, a contact address,
 * and an optional phone number that is stored but never presented as verified.
 */

/** Facebook and most social products require 13+. We enforce the same floor. */
export const MIN_SIGNUP_AGE = 13;
export const MAX_SIGNUP_AGE = 120;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function emailError(value: string): string | null {
  const email = normalizeEmail(value);
  if (!email) return "Enter your email address.";
  if (!EMAIL_PATTERN.test(email)) return "Enter a valid email address, like name@example.com.";
  return null;
}

export function passwordError(value: string): string | null {
  if (!value) return "Choose a password.";
  if (value.length < 8) return "Use at least 8 characters.";
  return null;
}

export function nameError(value: string, label: "first name" | "last name"): string | null {
  const name = value.trim();
  if (!name) return `Enter your ${label}.`;
  if (name.length < 2) return `Your ${label} must be at least 2 characters.`;
  if (name.length > 50) return `Your ${label} must be 50 characters or fewer.`;
  return null;
}

/** Strict `YYYY-MM-DD` parse. Returns null for malformed or impossible dates. */
export function parseBirthday(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function ageInYears(birthday: string, now: Date = new Date()): number | null {
  const date = parseBirthday(birthday);
  if (!date) return null;
  let age = now.getUTCFullYear() - date.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - date.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < date.getUTCDate())) age -= 1;
  return age;
}

export function birthdayError(value: string, now: Date = new Date()): string | null {
  if (!value.trim()) return "Enter your date of birth.";
  const age = ageInYears(value, now);
  if (age === null) return "Enter a valid date of birth.";
  if (age < 0) return "Your birthday cannot be in the future.";
  if (age < MIN_SIGNUP_AGE) return `You must be at least ${MIN_SIGNUP_AGE} to create an account.`;
  if (age > MAX_SIGNUP_AGE) return "Enter a valid date of birth.";
  return null;
}

/**
 * Phone numbers are optional and stored unverified. We keep a leading `+` when
 * the user supplied one and otherwise store bare digits; no formatting claims.
 */
export function normalizePhone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[^\d]/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return trimmed.startsWith("+") ? `+${digits}` : digits;
}

export function phoneError(value: string): string | null {
  if (!value.trim()) return null;
  if (normalizePhone(value)) return null;
  return "Enter a phone number with 7 to 15 digits, or leave it blank.";
}

export function fullName(firstName: string, lastName: string): string {
  return [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
}
