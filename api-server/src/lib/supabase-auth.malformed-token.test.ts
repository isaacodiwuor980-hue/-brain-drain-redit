import { describe, expect, it, vi } from "vitest";
// Supabase Auth is NOT configured in this scenario: the point of these tests
// is that malformed user input must never surface the server's configuration
// error (HTTP 500). Junk classifies as invalid credentials (401) first.
vi.mock("./config", () => ({ config: { supabase: { url: "", publishableKey: "" } } }));
import {
  verifySupabaseToken,
  SupabaseAuthConfigurationError,
  SupabaseAuthInvalidTokenError,
} from "./supabase-auth";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("malformed tokens never surface configuration errors", () => {
  it("rejects dot-count garbage as invalid credentials", async () => {
    await expect(verifySupabaseToken("not.a.jwt")).rejects.toBeInstanceOf(
      SupabaseAuthInvalidTokenError,
    );
  });

  it("rejects undecodable or non-object JWT segments as invalid credentials", async () => {
    for (const junk of [
      "!!!.???.$$$",
      "a..c",
      `${encode("string-header")}.${encode({ sub: "x" })}.sig`,
      `${encode({ alg: "HS256" })}.${encode([1, 2])}.sig`,
    ]) {
      await expect(verifySupabaseToken(junk)).rejects.toBeInstanceOf(SupabaseAuthInvalidTokenError);
    }
  });

  it("reports missing configuration only for JWT-shaped tokens", async () => {
    const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "x" })}.synthetic-signature`;
    await expect(verifySupabaseToken(jwt)).rejects.toBeInstanceOf(SupabaseAuthConfigurationError);
  });
});
