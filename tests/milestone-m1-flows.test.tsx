/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  reputation: { xp: 0, streak: 0, level: 1 } as { xp: number; streak: number; level: number } | null,
  missions: [] as { status: string }[],
  toast: vi.fn(),
}));

vi.mock("@/hooks/use-reputation", () => ({
  useReputation: () => ({ reputation: m.reputation }),
}));
vi.mock("@/hooks/use-missions", () => ({
  useMissions: () => ({ missions: m.missions }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: m.toast }),
}));

import { MomentumWidget } from "../momentum/MomentumWidget";
import NotFound from "../pages/not-found";
import { ReportBugModal } from "../ReportBugModal";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  vi.clearAllMocks();
  localStorage.clear();
  m.reputation = { xp: 0, streak: 0, level: 1 };
  m.missions = [];
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function renderEl(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
}

describe("Milestone M1 fixes", () => {
  it("serves legal documents as valid semantic HTML5 with external CSP-safe CSS", () => {
    const legalCss = readFileSync(path.resolve(process.cwd(), "public/legal.css"), "utf8");
    expect(legalCss).toContain("prefers-color-scheme: dark");

    for (const file of ["public/privacy-policy.html", "public/terms-of-service.html"]) {
      const html = readFileSync(path.resolve(process.cwd(), file), "utf8");
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("<main>");
      expect(html).toContain("<h1>");
      expect(html).toContain('<link rel="stylesheet" href="/legal.css" />');
      expect(html).not.toContain("<style");
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/^#+\s/m);
    }
  });

  it("updates HomeFeed empty state CTA and shows Circles + ReasoningTree unconditionally", () => {
    const src = readFileSync(path.resolve(process.cwd(), "pages/HomeFeed.tsx"), "utf8");
    expect(src).toContain("Write Your First Post");
    expect(src).toContain("Build a Decision Brain");
    expect(src).not.toContain("Share Your First Brain");
    expect(src).not.toContain("{posts.length > 0 && (");
  });

  it("replaces misleading +50 XP / streak protection copy in MomentumWidget", async () => {
    await renderEl(<MomentumWidget />);
    expect(container.textContent).toContain("Start your first Pathway");
    expect(container.textContent).not.toContain("+50 XP");
    expect(container.textContent).not.toContain("streak protection");
  });

  it("renders user-facing 404 screen with navigation back home and to library", async () => {
    await renderEl(<NotFound />);
    expect(container.textContent).toContain("404 Page Not Found");
    expect(container.textContent).not.toContain("Did you forget to add the page to the router?");
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/");
    expect(hrefs).toContain("/library");
  });

  it("lets ReportBugModal copy structured diagnostics and save locally with honest copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "MindSpoolTestUA/1.0",
      clipboard: { writeText },
    });

    await renderEl(<ReportBugModal isOpen defaultError="Sample crash" onClose={vi.fn()} />);

    const textarea = document.body.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "Step 1 failed cleanly");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const copyBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Copy Summary"),
    )!;
    expect(copyBtn).toBeTruthy();
    await act(async () => copyBtn.click());

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = JSON.parse(writeText.mock.calls[0][0]);
    expect(copied.description).toBe("Step 1 failed cleanly");
    expect(copied.defaultError).toBe("Sample crash");
    expect(copied.userAgent).toBe("MindSpoolTestUA/1.0");

    const saveBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Save Locally"),
    )!;
    expect(saveBtn).toBeTruthy();
    await act(async () => saveBtn.click());

    const stored = JSON.parse(localStorage.getItem("brain_builder_bug_reports") ?? "[]");
    expect(stored).toHaveLength(1);
    expect(stored[0].description).toBe("Step 1 failed cleanly");
    expect(stored[0].status).toBe("saved_locally");
    expect(m.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Saved on this device" }),
    );
  });
});
