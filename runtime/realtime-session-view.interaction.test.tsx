// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveMediaMode, RealtimeSession } from "@/lib/extension-types";

const state = vi.hoisted(() => ({
  session: null as RealtimeSession | null,
  setMediaMode: vi.fn(async (mode: LiveMediaMode) => {
    if (state.session) state.session = { ...state.session, mediaMode: mode };
  }),
  sendChat: vi.fn(async () => {}),
  toast: vi.fn(),
}));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  const Div = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>>(
    ({ initial: _i, animate: _a, exit: _e, transition: _t, variants: _v, drag: _d, dragConstraints: _dc, dragElastic: _de, onDragEnd: _ode, whileDrag: _wd, ...props }, ref) => <div ref={ref} {...props} />,
  );
  return { motion: { div: Div }, AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</> };
});
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "host-1", displayName: "Host" } }),
}));
vi.mock("@/lib/user-data", () => ({
  userIdOr: () => "host-1",
  displayNameOr: () => "Host",
}));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@/lib/db", () => ({ idb: { get: vi.fn(), getAllByIndex: vi.fn() } }));
vi.mock("@/hooks/use-realtime-session", () => ({
  useRealtimeSession: () => ({
    session: state.session,
    joinSession: vi.fn(),
    navigateNode: vi.fn(),
    setMediaMode: state.setMediaMode,
    grantMic: vi.fn(),
    setMuted: vi.fn(),
    sendChat: state.sendChat,
  }),
}));
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Pass,
  };
});

import { RealtimeSessionView } from "./RealtimeSessionView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeFakeStream() {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  return {
    track,
    stream: {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    } as unknown as MediaStream,
  };
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
  constructor() {
    FakeMediaRecorder.instances.push(this);
  }
}

let container: HTMLDivElement;
let root: Root;
let urlCounter = 0;
let createObjectURLSpy: ReturnType<typeof vi.fn>;
let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
const originalSrcObjectDescriptor = Object.getOwnPropertyDescriptor(
  window.HTMLMediaElement.prototype,
  "srcObject",
);

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window.HTMLMediaElement.prototype, "srcObject", {
    configurable: true,
    get() {
      return (this as HTMLMediaElement & { _srcObj?: unknown })._srcObj ?? null;
    },
    set(value) {
      (this as HTMLMediaElement & { _srcObj?: unknown })._srcObj = value;
    },
  });
  FakeMediaRecorder.instances = [];
  urlCounter = 0;
  createObjectURLSpy = vi.fn(() => `blob:rec-${++urlCounter}`);
  revokeObjectURLSpy = vi.fn();
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: createObjectURLSpy,
    revokeObjectURL: revokeObjectURLSpy,
  });

  state.session = {
    id: "sess-1",
    title: "Live Session",
    brainId: "",
    hostUserId: "host-1",
    activeNodeId: "",
    status: "active",
    mediaMode: "screen",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    participants: {
      "host-1": {
        userId: "host-1",
        displayName: "Host",
        role: "host",
        joinedAt: Date.now(),
        canSpeak: true,
        isMuted: false,
      },
    },
    chatMessages: [],
  };

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  if (originalSrcObjectDescriptor) {
    Object.defineProperty(window.HTMLMediaElement.prototype, "srcObject", originalSrcObjectDescriptor);
  }
  vi.unstubAllGlobals();
});

describe("RealtimeSessionView media lifecycle", () => {
  it("attaches PiP camera stream after the PiP video mounts and cleans up recording blob URLs", async () => {
    const screen = makeFakeStream();
    const cam = makeFakeStream();
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getDisplayMedia: vi.fn(async () => screen.stream),
        getUserMedia: vi.fn(async () => cam.stream),
      },
    });

    await act(async () => {
      root.render(<RealtimeSessionView sessionId="sess-1" onClose={vi.fn()} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const pipBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Cam Bubble"),
    )!;
    expect(pipBtn).toBeTruthy();
    await act(async () => {
      pipBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const videos = Array.from(container.querySelectorAll("video"));
    expect(videos).toHaveLength(2);
    expect((videos[1] as HTMLVideoElement & { srcObject?: unknown }).srcObject).toBe(cam.stream);

    // Record twice and confirm the first blob URL is revoked before replacing.
    const recBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Record"),
    )!;
    act(() => recBtn.click());
    const stopBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Stop Rec"),
    )!;
    act(() => stopBtn.click());
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);

    const recBtn2 = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Record"),
    )!;
    act(() => recBtn2.click());
    const stopBtn2 = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Stop Rec"),
    )!;
    act(() => stopBtn2.click());

    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:rec-1");
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);

    // Start a 3rd recording and unmount while active -> unmount must not create/leak rec-3.
    const recBtn3 = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Record"),
    )!;
    act(() => recBtn3.click());

    await act(async () => root.unmount());
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:rec-2");
    expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(screen.track.stop).toHaveBeenCalled();
    expect(cam.track.stop).toHaveBeenCalled();
  });

  it("requires explicit consent before recording when other participants are present", async () => {
    const screen = makeFakeStream();
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getDisplayMedia: vi.fn(async () => screen.stream),
        getUserMedia: vi.fn(async () => screen.stream),
      },
    });
    state.session = {
      ...state.session!,
      participants: {
        ...state.session!.participants,
        "guest-2": {
          userId: "guest-2",
          displayName: "Guest Two",
          role: "spectator",
          joinedAt: Date.now(),
          canSpeak: false,
          isMuted: true,
        },
      },
    };

    await act(async () => {
      root.render(<RealtimeSessionView sessionId="sess-1" onClose={vi.fn()} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Local Session Room (no realtime server)");

    const recBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Record"),
    )!;
    act(() => recBtn.click());

    // Recording must NOT start before consent confirmation.
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    const banner = container.querySelector('[data-testid="record-consent-banner"]');
    expect(banner?.textContent).toContain("1 other participant present");

    const cancelBtn = container.querySelector('[data-testid="cancel-record-consent"]') as HTMLButtonElement;
    act(() => cancelBtn.click());
    expect(container.querySelector('[data-testid="record-consent-banner"]')).toBeNull();
    expect(FakeMediaRecorder.instances).toHaveLength(0);

    act(() => recBtn.click());
    const confirmBtn = container.querySelector('[data-testid="confirm-record-consent"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(state.sendChat).toHaveBeenCalledWith(
      "host-1",
      "Host",
      expect.stringContaining("participant consent"),
    );
  });
});
