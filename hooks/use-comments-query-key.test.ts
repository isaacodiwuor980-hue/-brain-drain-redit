import { describe, expect, it } from "vitest";
import { commentQueryKey } from "./use-comments";

describe("comment query ownership", () => {
  it("scopes identical post threads to the active account", () => {
    expect(commentQueryKey("post-1", "alice")).toEqual(["comments", "post", "post-1", "alice"]);
    expect(commentQueryKey("post-1", "bob")).toEqual(["comments", "post", "post-1", "bob"]);
    expect(commentQueryKey("post-1", "alice")).not.toEqual(commentQueryKey("post-1", "bob"));
  });

  it("uses an explicit signed-out cache namespace", () => {
    expect(commentQueryKey("post-1", null)).toEqual(["comments", "post", "post-1", "signed-out"]);
    expect(commentQueryKey("post-1", undefined)).toEqual(["comments", "post", "post-1", "signed-out"]);
  });
});
