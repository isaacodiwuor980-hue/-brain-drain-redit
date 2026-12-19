import { describe, expect, it } from "vitest";
import { isValidRequestHost, safeRequestOrigin } from "../lib/request-origin";

describe("request-derived origin hardening (Host-header injection)", () => {
  it("accepts plain hostnames, ports, and bracketed IPv6", () => {
    expect(isValidRequestHost("example.com")).toBe(true);
    expect(isValidRequestHost("localhost:3000")).toBe(true);
    expect(isValidRequestHost("sub.domain.co.uk:8080")).toBe(true);
    expect(isValidRequestHost("[::1]:3000")).toBe(true);
  });

  it("rejects injection shapes", () => {
    expect(isValidRequestHost('x.com" /><script>alert(1)</script>')).toBe(false);
    expect(isValidRequestHost("evil.com/path")).toBe(false);
    expect(isValidRequestHost("evil.com:80:80")).toBe(false);
    expect(isValidRequestHost("javascript:alert(1)")).toBe(false);
    expect(isValidRequestHost("")).toBe(false);
    expect(isValidRequestHost(undefined)).toBe(false);
  });

  it("falls back to the configured origin when the Host is poisoned", () => {
    expect(safeRequestOrigin("https", 'a.com"><x', "https://mindspool.app")).toBe(
      "https://mindspool.app",
    );
    expect(safeRequestOrigin("https", "good.com")).toBe("https://good.com");
    expect(safeRequestOrigin("http", "localhost:3000")).toBe("http://localhost:3000");
  });

  it("prefers the operator-configured canonical origin over ANY request Host", () => {
    // A syntactically valid but attacker-chosen Host must never reach
    // canonical/sitemap/SEO output (host-header poisoning).
    expect(
      safeRequestOrigin("https", "evil.com", "", "https://mindspool.app/"),
    ).toBe("https://mindspool.app");
    expect(
      safeRequestOrigin("https", "mindspool.app", "", "https://mindspool.app"),
    ).toBe("https://mindspool.app");
    // Without a canonical, the validated request origin is the fallback.
    expect(safeRequestOrigin("https", "evil.com")).toBe("https://evil.com");
    expect(safeRequestOrigin("https", 'x.com"><x', "", "https://mindspool.app")).toBe(
      "https://mindspool.app",
    );
  });
});
