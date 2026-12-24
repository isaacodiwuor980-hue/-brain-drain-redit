/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ setLocation: vi.fn(), navigate: vi.fn() }));
vi.mock("wouter", () => ({ useLocation: () => ["/settings", m.setLocation] }));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Wrapper = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Wrapper,
    DropdownMenuTrigger: Wrapper,
    DropdownMenuContent: Wrapper,
    DropdownMenuLabel: Wrapper,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) =>
      <button onClick={onClick}>{children}</button>,
  };
});

import { CreateMenu } from "@/components/CreateMenu";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;
const wizardEvent = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.addEventListener("bd:open-brain-wizard", wizardEvent);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  window.removeEventListener("bd:open-brain-wizard", wizardEvent);
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
});

async function renderMenu(onNavigate?: (href: string) => boolean | void) {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<CreateMenu onNavigate={onNavigate} />));
  const item = Array.from(element!.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("New Brain"),
  );
  expect(item).toBeDefined();
  return item!;
}

describe("CreateMenu navigation gate", () => {
  it("does not navigate or open the wizard when the gate cancels", async () => {
    m.navigate.mockReturnValue(false);
    const item = await renderMenu(m.navigate);
    await act(async () => item.click());
    expect(m.navigate).toHaveBeenCalledWith("/library?create=brain");
    expect(m.setLocation).not.toHaveBeenCalled();
    expect(wizardEvent).not.toHaveBeenCalled();
  });

  it("uses the gated callback and only then broadcasts the same-route event", async () => {
    m.navigate.mockReturnValue(true);
    const item = await renderMenu(m.navigate);
    await act(async () => item.click());
    expect(m.navigate).toHaveBeenCalledWith("/library?create=brain");
    expect(wizardEvent).toHaveBeenCalledTimes(1);
  });

  it("retains the standalone navigation fallback", async () => {
    const item = await renderMenu();
    await act(async () => item.click());
    expect(m.setLocation).toHaveBeenCalledWith("/library?create=brain");
    expect(wizardEvent).toHaveBeenCalledTimes(1);
  });
});
