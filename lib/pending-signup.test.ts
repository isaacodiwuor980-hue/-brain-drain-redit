import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSignupProfilePatch,
  clearPendingSignup,
  readPendingSignup,
  stashPendingSignup,
  type PendingSignup,
} from "./pending-signup";
import { audienceFor } from "./profile-patch";
import { ProfilePatchSchema } from "../api-server/src/routes/me";

/** Minimal in-memory Storage so the module runs under the node test env. */
function installStorage() {
  const map = new Map<string, string>();
  const store: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: store,
    configurable: true,
    writable: true,
  });
  return store;
}

const draft: PendingSignup = {
  email: "Isaac@Example.com",
  displayName: "Isaac Aura",
  fields: {
    birthday: "2005-05-05",
    gender: "Male",
    genderVisibility: "only_me",
    phone: "+254101194573",
  },
  stashedAt: 1_700_000_000_000,
};

let store: Storage;

beforeEach(() => {
  store = installStorage();
  store.clear();
});

describe("pending sign-up hand-off", () => {
  it("round-trips a draft for the matching address, case-insensitively", () => {
    stashPendingSignup(draft);
    const restored = readPendingSignup("isaac@example.com");
    expect(restored).not.toBeNull();
    expect(restored?.displayName).toBe("Isaac Aura");
    expect(restored?.fields).toEqual(draft.fields);
  });

  it("never hands another account's draft to a different address", () => {
    stashPendingSignup(draft);
    expect(readPendingSignup("someone.else@example.com")).toBeNull();
    // The mismatched read must not destroy the legitimate draft either.
    expect(readPendingSignup("isaac@example.com")).not.toBeNull();
  });

  it("returns null without an address", () => {
    stashPendingSignup(draft);
    expect(readPendingSignup(null)).toBeNull();
    expect(readPendingSignup(undefined)).toBeNull();
  });

  it("discards malformed payloads instead of partially applying them", () => {
    store.setItem("mindspool-pending-signup", "{not json");
    expect(readPendingSignup("isaac@example.com")).toBeNull();
    expect(store.getItem("mindspool-pending-signup")).toBeNull();

    store.setItem("mindspool-pending-signup", JSON.stringify({ email: "isaac@example.com" }));
    expect(readPendingSignup("isaac@example.com")).toBeNull();
  });

  it("drops unrecognised visibility values", () => {
    store.setItem(
      "mindspool-pending-signup",
      JSON.stringify({ ...draft, fields: { ...draft.fields, genderVisibility: "friends" } }),
    );
    expect(readPendingSignup("isaac@example.com")?.fields.genderVisibility).toBeUndefined();
  });

  it("clears the stash on request", () => {
    stashPendingSignup(draft);
    clearPendingSignup();
    expect(readPendingSignup("isaac@example.com")).toBeNull();
  });

  it("survives a storage implementation that throws", () => {
    const hostile = {
      ...installStorage(),
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    } as Storage;
    Object.defineProperty(globalThis, "localStorage", {
      value: hostile,
      configurable: true,
      writable: true,
    });
    expect(() => stashPendingSignup(draft)).not.toThrow();
    expect(readPendingSignup("isaac@example.com")).toBeNull();
    expect(() => clearPendingSignup()).not.toThrow();
  });
});

describe("buildSignupProfilePatch", () => {
  it("preserves existing personal details instead of replacing the jsonb document", () => {
    const patch = buildSignupProfilePatch(
      { displayName: "Isaac Aura", fields: draft.fields },
      { location: "Nairobi", languages: ["English"] },
    );
    expect(patch.displayName).toBe("Isaac Aura");
    expect(patch.personalDetails).toEqual({
      location: "Nairobi",
      languages: ["English"],
      birthday: "2005-05-05",
      gender: "Male",
      // The audience is written to the one canonical key the editor reads.
      visibility: { gender: "only_me" },
      phone: "+254101194573",
    });
  });

  it("writes the gender audience to visibility.gender, never the legacy duplicate key", () => {
    // Regression: the wizard used to store `genderVisibility`, which neither
    // the edit-profile accordion nor the profile page reads (they call
    // audienceFor → personalDetails.visibility.gender). A sign-up choice of
    // "Only me" therefore showed as "Public" on the very next screen.
    const patch = buildSignupProfilePatch(
      { displayName: "Isaac Aura", fields: draft.fields },
      { location: "Nairobi", visibility: { location: "only_me" } },
    );
    const details = patch.personalDetails!;
    expect(details.visibility).toEqual({ location: "only_me", gender: "only_me" });
    expect(details).not.toHaveProperty("genderVisibility");
    // Preserves an existing audience map instead of replacing it.
    expect(Object.keys(details.visibility ?? {}).sort()).toEqual(["gender", "location"]);
  });

  it("leaves the audience untouched when the user's gender is skipped", () => {
    const patch = buildSignupProfilePatch(
      { displayName: "Isaac Aura", fields: { birthday: "2005-05-05" } },
      { visibility: { location: "only_me" } },
    );
    expect(patch.personalDetails?.visibility).toEqual({ location: "only_me" });
  });

  it("fills only missing fields when retrying a deferred draft", () => {
    // A stash that failed to apply stays on the device and is retried on the
    // next sign-in. By then the user may have edited their profile, so the
    // retry must never revert a newer value or a name they chose.
    const patch = buildSignupProfilePatch(
      { displayName: "Wizard Name", fields: draft.fields },
      {
        birthday: "1990-01-01",
        gender: "Female",
        phone: "+254700000000",
        visibility: { gender: "public", location: "only_me" },
      },
      { fillMissingOnly: true, existingDisplayName: "Edited Name" },
    );
    expect(patch.displayName).toBe("Edited Name");
    expect(patch.personalDetails).toEqual({
      birthday: "1990-01-01",
      gender: "Female",
      phone: "+254700000000",
      visibility: { gender: "public", location: "only_me" },
    });
  });

  it("still fills empty fields on a deferred retry", () => {
    const patch = buildSignupProfilePatch(
      { displayName: "Wizard Name", fields: draft.fields },
      { visibility: { location: "only_me" } },
      { fillMissingOnly: true },
    );
    expect(patch.personalDetails?.birthday).toBe("2005-05-05");
    expect(patch.personalDetails?.gender).toBe("Male");
    expect(patch.personalDetails?.phone).toBe("+254101194573");
    expect(patch.personalDetails?.visibility).toEqual({ location: "only_me", gender: "only_me" });
  });

  it("a wizard Only-me choice is what the editor and profile page read back", () => {
    // End-to-end of the original defect: the draft stored its audience under a
    // key the reader never looked at, so "Only me" rendered as "Public" on the
    // very next screen. This drives the same path the app does.
    const patch = buildSignupProfilePatch({ displayName: "Isaac Aura", fields: draft.fields });
    const profile = {
      id: "u1",
      username: "isaac",
      displayName: "Isaac Aura",
      bio: "",
      followerCount: 0,
      followingCount: 0,
      personalDetails: patch.personalDetails,
    };
    expect(audienceFor(profile, "gender")).toBe("only_me");
    // And the patch is valid against the strict API schema.
    expect(ProfilePatchSchema.safeParse(patch).success).toBe(true);
  });

  it("omits optional fields the user skipped", () => {
    const patch = buildSignupProfilePatch({
      displayName: "Isaac Aura",
      fields: { birthday: "2005-05-05" },
    });
    expect(patch.personalDetails).toEqual({ birthday: "2005-05-05" });
  });
});
