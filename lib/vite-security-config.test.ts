import { describe, expect, it } from "vitest";
import viteConfig from "../vite.config";

describe("Vite host-header security", () => {
  it("keeps development and preview hostname validation enabled", () => {
    // Vite's default allowlist includes localhost and IP addresses. Setting
    // allowedHosts=true opts out and permits DNS-rebinding requests.
    expect(viteConfig.server?.allowedHosts).not.toBe(true);
    expect(viteConfig.preview?.allowedHosts).not.toBe(true);
  });
});
