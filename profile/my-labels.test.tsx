// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ api: { get, request: vi.fn() } }));
vi.mock("@/lib/env", () => ({ env: { apiEnabled: true } }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("@/lib/user-data", () => ({ isGuestUser: () => false }));
vi.mock("@/lib/verified-auth-token", () => ({ getVerifiedAuthToken: async () => "t" }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
import { MyLabels } from "./MyLabels";

test("shows the label, what is still needed, and both choices off", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  get.mockResolvedValue({
    expertise: [{ domain: "gardening", level: "contributor", label: "Active contributor in gardening", verifiedEvidence: 4, missing: ["a second independent verifier"] }],
    socialStyle: "Introvert",
    visibility: { showExpertise: false, showSocialStyle: false },
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => { root.render(<MyLabels />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(host.textContent).toContain("Active contributor in gardening");
  expect(host.textContent).toContain("Still needed for expert: a second independent verifier.");
  expect(host.textContent).toContain("Introvert (from your test)");
  expect([...host.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute("aria-checked"))).toEqual(["false", "false"]);
  act(() => root.unmount());
});
