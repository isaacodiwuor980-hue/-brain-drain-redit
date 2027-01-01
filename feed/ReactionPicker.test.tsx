// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ReactionPicker } from "./ReactionPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ReactionPicker", () => {
  it("offers all four weights, reports the choice and closes on Escape or an outside press", () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(<ReactionPicker direction="upvote" disabled={false} onPick={onPick} onClose={onClose} />));

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((b) => b.getAttribute("aria-label")!.split(":")[0])).toEqual(["Mouth", "Lunch", "House", "Life"]);
    expect(document.activeElement).toBe(buttons[0]);
    act(() => buttons[2].click());
    expect(onPick.mock.calls[0][0]).toBe("house");

    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(2);

    act(() => root.unmount());
    container.remove();
  });
});
