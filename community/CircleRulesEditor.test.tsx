// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CircleAutoModerator } from "./CircleRulesEditor";
import { moderateCirclePost, saveModeration } from "@/lib/circle-automod";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CircleAutoModerator", () => {
  beforeEach(() => localStorage.clear());

  it("shows an active pause and removes it on request", () => {
    saveModeration("c", {
      rules: [{ id: "r", title: "No adverts", details: "" }],
      checks: [{ id: "k", ruleId: "r", trigger: "link", value: "", action: "pause", days: 3, enabled: true }],
    });
    moderateCirclePost({ circleId: "c", userId: "u", text: "x.com" });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(<CircleAutoModerator circleId="c" onAddRule={() => {}} />));
    const lift = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Lift pause");
    expect(lift).toBeDefined();
    act(() => lift!.click());
    expect(host.textContent).not.toContain("Posting is paused");
    act(() => root.unmount());
  });
});
