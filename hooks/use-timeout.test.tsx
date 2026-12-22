/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTimeout } from "./use-timeout";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot> | null = null;

function Probe({ onFire }: { onFire: () => void }) {
  const { schedule, cancel } = useTimeout();
  useEffect(() => {
    schedule(onFire, 100);
    return cancel;
  }, [schedule, cancel, onFire]);
  return null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  container.remove();
  vi.useRealTimers();
});

describe("useTimeout", () => {
  it("runs a scheduled callback once", async () => {
    const onFire = vi.fn();
    await act(async () => root?.render(<Probe onFire={onFire} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending callback when its component unmounts", async () => {
    const onFire = vi.fn();
    await act(async () => root?.render(<Probe onFire={onFire} />));
    await act(async () => root?.unmount());
    root = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(onFire).not.toHaveBeenCalled();
  });
});
