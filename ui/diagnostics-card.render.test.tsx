// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The diagnostics card shows what the device reported, including what it could not
 * report. These tests drive the real component with a stubbed collector.
 */

const mock = vi.hoisted(() => ({
  collect: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/device-diagnostics", () => ({ collectDeviceDiagnostics: mock.collect }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));

import { DiagnosticsCard } from "./diagnostics-card";

const baseReport = {
  appVersion: "2026-12-17-local",
  environment: "production",
  generatedAt: "2026-12-17T10:00:00.000Z",
  storage: { usedBytes: 2048, quotaBytes: 5 * 1024 * 1024 },
  stores: [
    { name: "Brains", count: 3 },
    { name: "Practice scenarios", count: 1 },
  ],
  unavailable: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(ownerId: string | null = "alice") {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DiagnosticsCard ownerId={ownerId} />);
  });
}

async function click(label: string) {
  const target = container.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null;
  expect(target, `control "${label}"`).toBeTruthy();
  await act(async () => {
    target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.collect.mockResolvedValue(baseReport);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("diagnostics card", () => {
  it("shows the build, storage and per-store counts it read", async () => {
    await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Diagnostics");
    expect(text).toContain("2026-12-17-local");
    expect(text).toContain("2.0 KB of 5.0 MB");
    expect(text).toContain("Brains");
    expect(text).toContain("3");
    expect(text).toContain("Nothing is uploaded");
    expect(mock.collect).toHaveBeenCalledWith("alice");
  });

  it("lists what the device could not report instead of showing a zero", async () => {
    mock.collect.mockResolvedValue({
      ...baseReport,
      storage: null,
      stores: [],
      unavailable: ["This browser does not report storage usage."],
    });
    await render();

    const text = container.textContent ?? "";
    expect(text).toContain("not reported by this browser");
    expect(text).toContain("This browser does not report storage usage.");
  });

  it("asks for a refresh and reports a read failure", async () => {
    mock.collect.mockResolvedValueOnce(baseReport).mockRejectedValueOnce(new Error("blocked"));
    await render();

    await click("Refresh diagnostics");
    expect(container.textContent).toContain("blocked");
  });

  it("copies the report and says when the clipboard refuses", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await render();

    await click("Copy diagnostics report");
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain("MindSpool diagnostics");
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Diagnostics copied" }),
    );

    writeText.mockRejectedValueOnce(new Error("denied"));
    await click("Copy diagnostics report");
    expect(mock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't copy diagnostics", variant: "destructive" }),
    );
  });

  it("explains why record counts are missing when signed out", async () => {
    await render(null);
    expect(mock.collect).toHaveBeenCalledWith(null);
    expect(container.textContent).toContain("Sign in to count this account's local records");
  });
});
