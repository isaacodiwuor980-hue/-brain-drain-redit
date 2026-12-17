import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSignupProfilePatch,
  clearPendingSignup,
  readPendingSignup,
  stashPendingSignup,
  type PendingSignup,
} from "./pending-signup";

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
      genderVisibility: "only_me",
      phone: "+254101194573",
    });
  });

  it("omits optional fields the user skipped", () => {
    const patch = buildSignupProfilePatch({
      displayName: "Isaac Aura",
      fields: { birthday: "2005-05-05" },
    });
    expect(patch.personalDetails).toEqual({ birthday: "2005-05-05" });
  });
});
