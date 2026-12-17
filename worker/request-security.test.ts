import { describe, expect, it } from "vitest";
import { createTrustedApiRequest, isValidIpAddress } from "./request-security";

describe("Cloudflare client IP validation", () => {
  it("accepts IPv4, IPv6 and IPv4-mapped IPv6 addresses", () => {
    for (const address of [
      "203.0.113.17",
      "0.0.0.0",
      "255.255.255.255",
      "::",
      "::1",
      "2001:db8::1",
      "2001:db8:0:1:2:3:4:5",
      "::ffff:192.0.2.1",
      "2001:db8::192.0.2.1",
    ]) {
      expect(isValidIpAddress(address), address).toBe(true);
    }
  });

  it("rejects malformed, ambiguous, scoped and out-of-range addresses", () => {
    for (const address of [
      "",
      "not-an-ip",
      "127.0.0.1:8080",
      "256.0.0.1",
      "192.168.1",
      "01.2.3.4",
      "2001:::1",
      "2001:db8::1::2",
      "1:2:3:4:5:6:7",
      "1:2:3:4:5:6:7:8:9",
      "fe80::1%eth0",
      "::ffff:256.0.2.1",
    ]) {
      expect(isValidIpAddress(address), address).toBe(false);
    }
  });
});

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
