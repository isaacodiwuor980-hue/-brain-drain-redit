import { describe, expect, it } from "vitest";
import { createTrustedApiRequest } from "./request-security";

describe("Cloudflare trusted API request headers", () => {
  it("replaces caller-supplied proxy headers and preserves the request body", async () => {
    const request = new Request("https://mindspool.example/api/posts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.99",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "http",
        forwarded: "for=198.51.100.99;proto=http;host=attacker.example",
        "x-real-ip": "198.51.100.99",
      },
      body: JSON.stringify({ title: "hello" }),
    });

    const trusted = createTrustedApiRequest(request, "203.0.113.17");
    expect(trusted).not.toBeNull();
    expect(trusted?.headers.get("x-forwarded-for")).toBe("203.0.113.17");
    expect(trusted?.headers.get("x-forwarded-host")).toBe("mindspool.example");
    expect(trusted?.headers.get("x-forwarded-proto")).toBe("https");
    expect(trusted?.headers.get("forwarded")).toBeNull();
    expect(trusted?.headers.get("x-real-ip")).toBeNull();
    await expect(trusted?.json()).resolves.toEqual({ title: "hello" });
  });

  it("rejects an absent or invalid platform client IP", () => {
    const request = new Request("https://mindspool.example/api/healthz");
    expect(createTrustedApiRequest(request, "")).toBeNull();
    expect(createTrustedApiRequest(request, "not-an-ip")).toBeNull();
  });
});
