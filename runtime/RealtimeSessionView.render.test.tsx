import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Dialog: Pass, DialogContent: Pass };
});

vi.mock("@/hooks/use-realtime-session", () => ({
  useRealtimeSession: () => ({
    session: null,
    isLoading: false,
    error: "Session not found on this device.",
    joinSession: vi.fn(),
    navigateNode: vi.fn(),
    setMediaMode: vi.fn(),
    grantMic: vi.fn(),
    setMuted: vi.fn(),
    sendChat: vi.fn(),
  }),
}));

vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { RealtimeSessionView } from "./RealtimeSessionView";

describe("RealtimeSessionView unavailable state", () => {
  it("shows the load error instead of silently rendering nothing", () => {
    const html = renderToStaticMarkup(
      <RealtimeSessionView sessionId="missing-session" onClose={() => undefined} />,
    );

    expect(html).toContain("Session not found on this device.");
    expect(html).toContain("Close");
  });
});
