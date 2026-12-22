import { describe, expect, it } from "vitest";
import { SupabaseError } from "./supabase";
import { parseSupabaseErrorBody } from "./http-errors";

describe("parseSupabaseErrorBody", () => {
  it("extracts code and message from JSON string bodies", () => {
    const err = new SupabaseError("fail", 400, JSON.stringify({ code: "22023", message: "bad input" }));
    expect(parseSupabaseErrorBody(err)).toEqual({ code: "22023", message: "bad input" });
  });

  it("extracts code and message from plain object bodies", () => {
    const err = new SupabaseError("fail", 409, { code: "40001", message: "conflict" });
    expect(parseSupabaseErrorBody(err)).toEqual({ code: "40001", message: "conflict" });
  });

  it("returns empty fields for malformed, non-object, array, or non-Supabase errors", () => {
    expect(parseSupabaseErrorBody(new Error("boom"))).toEqual({ code: "", message: "" });
    expect(parseSupabaseErrorBody(new SupabaseError("fail", 502, "<html>bad gateway</html>"))).toEqual({ code: "", message: "" });
    expect(parseSupabaseErrorBody(new SupabaseError("fail", 502, ["22023"]))).toEqual({ code: "", message: "" });
    expect(parseSupabaseErrorBody(new SupabaseError("fail", 502, { code: 123, message: null }))).toEqual({ code: "", message: "" });
  });
});
