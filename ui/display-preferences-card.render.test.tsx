/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DISPLAY_PREFERENCES_KEY, readDisplayPreferences } from "@/lib/display-preferences";
import { DisplayPreferencesCard } from "./display-preferences-card";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DisplayPreferencesCard />);
  });
}

/** Buttons inside one labelled group (both groups offer a "Default" choice). */
const groupButton = (groupLabelAttr: string, label: string) => {
  const group = container.querySelector(`[aria-labelledby="${groupLabelAttr}"]`);
  return Array.from(group?.querySelectorAll("button") ?? []).find((el) =>
    (el.textContent ?? "").startsWith(label),
  ) as HTMLButtonElement | undefined;
};

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  const rootEl = document.documentElement;
  rootEl.removeAttribute("data-reduce-motion");
  rootEl.removeAttribute("data-text-scale");
  rootEl.removeAttribute("data-contrast");
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("DisplayPreferencesCard", () => {
  it("starts from the stored preferences and pressing a choice applies it", async () => {
    localStorage.setItem(
      DISPLAY_PREFERENCES_KEY,
      JSON.stringify({ reduceMotion: true, textScale: "large", contrast: "default" }),
    );
    await render();

    const switchEl = container.querySelector("#a11y-reduce-motion") as HTMLElement;
    expect(switchEl.getAttribute("aria-checked")).toBe("true");
    expect(groupButton("a11y-text-scale-label", "Larger")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(groupButton("a11y-contrast-label", "Default")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("writes larger text to storage and to the document element", async () => {
    await render();

    await act(async () => groupButton("a11y-text-scale-label", "Larger")!.click());

    expect(document.documentElement.getAttribute("data-text-scale")).toBe("large");
    expect(readDisplayPreferences().textScale).toBe("large");
    expect(groupButton("a11y-text-scale-label", "Larger")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(groupButton("a11y-text-scale-label", "Default")?.getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("turns reduce motion on and off again", async () => {
    await render();

    await act(async () => (container.querySelector("#a11y-reduce-motion") as HTMLElement).click());
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("on");
    expect(readDisplayPreferences().reduceMotion).toBe(true);

    await act(async () => (container.querySelector("#a11y-reduce-motion") as HTMLElement).click());
    expect(document.documentElement.hasAttribute("data-reduce-motion")).toBe(false);
    expect(readDisplayPreferences().reduceMotion).toBe(false);
  });

  it("applies higher contrast and labels it as a this-device preference", async () => {
    await render();

    expect(container.textContent).toContain("Applies to MindSpool on this device");

    await act(async () => groupButton("a11y-contrast-label", "Higher")!.click());
    expect(document.documentElement.getAttribute("data-contrast")).toBe("high");
    expect(readDisplayPreferences().contrast).toBe("high");
    expect(groupButton("a11y-contrast-label", "Higher")?.getAttribute("aria-pressed")).toBe("true");
  });
});
