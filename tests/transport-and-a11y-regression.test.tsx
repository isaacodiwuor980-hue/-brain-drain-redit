/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchWithTimeout } from "../lib/fetch-timeout";
import { RuntimeEngine } from "../RuntimeEngine";
import { BrainChatRuntime } from "../runtime/BrainChatRuntime";
import { PathwaysTab } from "../library/PathwaysTab";
import { ImportModal } from "../ImportModal";
import { CommandPalette } from "../ui/command-palette";
import { readFileSync } from "node:fs";
import type { Brain, Node } from "../lib/types";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  createPathway: vi.fn(),
  forkPathway: vi.fn(),
  importBrains: vi.fn(),
  brains: [
    {
      id: "brain-1",
      title: "Debug Checklist",
      description: "Step through failure signals",
      category: "Engineering",
      created_at: 1,
      root_node_id: "node-1",
      localOwnerId: "u1",
    },
  ] as Brain[],
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", uid: "u1", displayName: "Alice", email: "alice@example.com", photoURL: null },
    isGuest: false,
    loading: false,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: state.toast }),
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({
    brains: state.brains,
    localBrains: state.brains,
    importBrains: state.importBrains,
  }),
}));

vi.mock("@/components/layout/navigation-context", () => ({
  useAppNavigation: () => vi.fn(),
}));

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ communities: [] }),
}));

vi.mock("@/hooks/use-pathways", () => ({
  usePathways: () => ({
    pathways: [],
    isLoading: false,
    createPathway: state.createPathway,
    forkPathway: state.forkPathway,
  }),
}));

vi.mock("framer-motion", async () => {
  const actual = await vi.importActual<typeof import("framer-motion")>("framer-motion");
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: new Proxy({}, {
      get: (_target, tag: string) => {
        const Component = ({
          children,
          initial: _initial,
          animate: _animate,
          exit: _exit,
          transition: _transition,
          variants: _variants,
          whileHover: _whileHover,
          whileTap: _whileTap,
          layout: _layout,
          ...rest
        }: Record<string, unknown>) => createElement(tag, rest, children as React.ReactNode);
        return Component;
      },
    }),
  };
});

vi.mock("@/lib/analytics", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  idb: {
    getStrict: vi.fn(async (store: string, key: string) => {
      if (store === "brains" && key === "brain-1") {
        return {
          id: "brain-1",
          title: "Decision Check",
          description: "Verify outcome",
          category: "General",
          created_at: 1,
          root_node_id: "node-result",
          localOwnerId: "u1",
        };
      }
      if (store === "branches" && key === "branch-main") {
        return {
          id: "branch-main",
          brain_id: "brain-1",
          name: "main",
          isMain: true,
          root_node_id: "node-result",
          created_at: 1,
        };
      }
      return undefined;
    }),
  },
}));

const sampleBrain: Brain = {
  id: "brain-1",
  title: "Decision Check",
  description: "Verify outcome",
  category: "General",
  created_at: 1,
  root_node_id: "node-result",
  localOwnerId: "u1",
};

const resultNode: Node = {
  id: "node-result",
  brain_id: "brain-1",
  branch_id: "main",
  node_type: "outcome",
  result_text: "Ship cleanly",
  localOwnerId: "u1",
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchWithTimeout", () => {
  it("aborts a stalled request when timeoutMs elapses", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = fetchWithTimeout("/api/slow", {}, 250);
    const assertion = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
  });

  it("propagates caller AbortSignal cancellation", async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const caller = new AbortController();
    const pending = fetchWithTimeout("/api/cancel", { signal: caller.signal }, 10_000);
    caller.abort(new DOMException("Cancelled", "AbortError"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("native share AbortError handling", () => {
  it("does not open Twitter fallback when navigator.share is cancelled in RuntimeEngine", async () => {
    const shareMock = vi.fn().mockRejectedValue(new DOMException("Share cancelled", "AbortError"));
    const openMock = vi.fn();
    Object.defineProperty(navigator, "share", { value: shareMock, configurable: true });
    vi.stubGlobal("open", openMock);

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <RuntimeEngine
            brain={sampleBrain}
            isOpen
            snapshot={{ brainId: "brain-1", branchId: "branch-main", rootNodeId: "node-result", nodes: [resultNode] }}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      const shareButton = [...document.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("Share Result"),
      );
      expect(shareButton).toBeTruthy();
    });
    const shareButton = [...document.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Share Result"),
    );
    expect(shareButton).toBeTruthy();

    await act(async () => {
      shareButton?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalledOnce();
    expect(openMock).not.toHaveBeenCalled();

    shareMock.mockRejectedValueOnce(new Error("Share unavailable"));
    await act(async () => {
      shareButton?.click();
      await Promise.resolve();
    });
    expect(openMock).toHaveBeenCalledOnce();
  });

  it("does not open Twitter fallback when navigator.share is cancelled in BrainChatRuntime", async () => {
    const shareMock = vi.fn().mockRejectedValue(new DOMException("Share cancelled", "AbortError"));
    const openMock = vi.fn();
    Object.defineProperty(navigator, "share", { value: shareMock, configurable: true });
    vi.stubGlobal("open", openMock);

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <BrainChatRuntime
            brain={sampleBrain}
            initialNodes={[resultNode]}
            isOpen
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });

    const shareButton = [...document.querySelectorAll("button")].find((btn) =>
      btn.textContent?.trim() === "Share",
    );
    expect(shareButton).toBeTruthy();

    await act(async () => {
      shareButton?.click();
      await Promise.resolve();
    });
    expect(shareMock).toHaveBeenCalledOnce();
    expect(openMock).not.toHaveBeenCalled();
  });
});

describe("keyboard accessibility semantics", () => {
  it("renders PathwaysTab brain picker items as <button> elements with aria-pressed", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PathwaysTab />
        </QueryClientProvider>,
      );
    });

    const openBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Create Pathway"),
    );
    expect(openBtn).toBeTruthy();
    await act(async () => {
      openBtn?.click();
    });

    const brainPickerButton = [...document.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Debug Checklist"),
    );
    expect(brainPickerButton).toBeTruthy();
    expect(brainPickerButton?.getAttribute("type")).toBe("button");
    expect(brainPickerButton?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      brainPickerButton?.click();
    });
    expect(brainPickerButton?.getAttribute("aria-pressed")).toBe("true");
  });

  it("renders ImportModal file dropzone as a <button> separate from the hidden file <input>", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ImportModal isOpen onClose={vi.fn()} onImport={vi.fn()} />
        </QueryClientProvider>,
      );
    });

    const dropzoneButton = [...document.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Select JSON File"),
    );
    expect(dropzoneButton).toBeTruthy();
    expect(dropzoneButton?.getAttribute("type")).toBe("button");
    expect(dropzoneButton?.querySelector('input[type="file"]')).toBeNull();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(fileInput).toBeTruthy();

    const exportJson = JSON.stringify({
      brains: [{ id: "brain-new", title: "Portable Brain", description: "Desc", category: "General", created_at: 1, root_node_id: null }],
      nodes: [],
    });
    const fakeFile = new File([exportJson], "brains.json", { type: "application/json" });
    Object.defineProperty(fileInput!, "files", { value: [fakeFile], configurable: true });
    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await vi.waitFor(() => {
      expect(document.querySelector("#import-brain-brain-new")).toBeTruthy();
    });
    const checkbox = document.querySelector("#import-brain-brain-new");
    const label = document.querySelector('label[for="import-brain-brain-new"]');
    expect(label).toBeTruthy();
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      (label as HTMLElement).click();
    });
    expect(checkbox?.getAttribute("aria-checked")).toBe("false");
  });

  it("closes CommandPalette and clears search query on dialog Escape and backdrop click", async () => {
    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CommandPalette open onOpenChange={onOpenChange} />
        </QueryClientProvider>,
      );
    });

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
    const input = document.querySelector('input[aria-label="Search brains, Circles and pages"]') as HTMLInputElement | null;
    expect(dialog).toBeTruthy();
    expect(input).toBeTruthy();

    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      valueSetter?.call(input, "debug");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input!.value).toBe("debug");

    await act(async () => {
      dialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(input!.value).toBe("");

    onOpenChange.mockClear();
    await act(async () => {
      dialog!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("uses a semantic <button> without nested <button> in HomeFeed create-post trigger", () => {
    const source = readFileSync("pages/HomeFeed.tsx", "utf8");
    const match = source.match(/aria-label="Create a new post"[\s\S]*?<\/button>/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toMatch(/<div[^>]*role="button"/);
    expect(match![0]).not.toMatch(/<button\b[\s\S]*<button\b/);
  });
});
