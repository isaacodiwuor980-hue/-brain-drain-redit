// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AgeCheckScreen } from "./AgeCheckScreen";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AgeCheckScreen", () => {
  it("does not save an under-13 birthday or continue without agreement", async () => {
    const onConfirm = vi.fn(async () => {});
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<AgeCheckScreen onConfirm={onConfirm} onSignOut={() => {}} />));
    const input = host.querySelector<HTMLInputElement>("#age-check-birthday")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    const type = (value: string) => act(async () => { setValue.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });

    await type("1990-05-05");
    await submit();
    expect(onConfirm).not.toHaveBeenCalled();

    await act(async () => { host.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(); });
    await type(`${new Date().getUTCFullYear() - 5}-01-01`);
    await submit();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(host.textContent).toContain("at least 13");

    await type("1990-05-05");
    await submit();
    expect(onConfirm).toHaveBeenCalledWith("1990-05-05");
    await act(async () => root.unmount());
  });
});
