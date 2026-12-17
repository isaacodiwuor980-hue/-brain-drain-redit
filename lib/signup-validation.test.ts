import { describe, expect, it } from "vitest";
import {
  ageInYears,
  birthdayError,
  emailError,
  fullName,
  nameError,
  normalizeEmail,
  normalizePhone,
  passwordError,
  phoneError,
} from "./signup-validation";

const NOW = new Date("2026-12-17T12:00:00Z");

describe("sign-up validation", () => {
  it("normalizes and validates email addresses", () => {
    expect(normalizeEmail("  Isaac@Example.COM ")).toBe("isaac@example.com");
    expect(emailError("isaac@example.com")).toBeNull();
    expect(emailError("")).toMatch(/enter your email/i);
    expect(emailError("isaac@example")).toMatch(/valid email/i);
    expect(emailError("isaac example.com")).toMatch(/valid email/i);
  });

  it("requires at least eight characters of password", () => {
    expect(passwordError("12345678")).toBeNull();
    expect(passwordError("short")).toMatch(/8 characters/i);
    expect(passwordError("")).toMatch(/choose a password/i);
  });

  it("validates real names", () => {
    expect(nameError("Isaac", "first name")).toBeNull();
    expect(nameError("A", "first name")).toMatch(/2 characters/i);
    expect(nameError("   ", "last name")).toMatch(/enter your last name/i);
    expect(nameError("x".repeat(51), "last name")).toMatch(/50 characters/i);
    expect(fullName("  Isaac ", " Aura ")).toBe("Isaac Aura");
  });

  it("rejects impossible calendar dates", () => {
    expect(ageInYears("2026-02-31", NOW)).toBeNull();
    expect(ageInYears("2005-13-01", NOW)).toBeNull();
    expect(ageInYears("not-a-date", NOW)).toBeNull();
  });

  it("computes age on the birthday boundary", () => {
    expect(ageInYears("2013-12-17", NOW)).toBe(13);
    expect(ageInYears("2013-12-18", NOW)).toBe(12);
    expect(ageInYears("2005-05-05", NOW)).toBe(21);
  });

  it("enforces the minimum age the way the reference flow does", () => {
    expect(birthdayError("2005-05-05", NOW)).toBeNull();
    expect(birthdayError("2013-12-17", NOW)).toBeNull();
    expect(birthdayError("2013-12-18", NOW)).toMatch(/at least 13/i);
    expect(birthdayError("2026-11-21", NOW)).toMatch(/at least 13/i);
    expect(birthdayError("2027-01-01", NOW)).toMatch(/future/i);
    expect(birthdayError("1900-01-01", NOW)).toMatch(/valid date/i);
    expect(birthdayError("", NOW)).toMatch(/enter your date of birth/i);
  });

  it("keeps phone numbers optional but well-formed", () => {
    expect(normalizePhone("+254 101 194 573")).toBe("+254101194573");
    expect(normalizePhone("0716405933")).toBe("0716405933");
    expect(normalizePhone("   ")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
    expect(phoneError("")).toBeNull();
    expect(phoneError("+254101194573")).toBeNull();
    expect(phoneError("12")).toMatch(/7 to 15 digits/i);
  });
});
