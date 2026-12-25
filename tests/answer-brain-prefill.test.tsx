/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("../NodeEditor", () => ({ NodeEditor: () => <div data-testid="node-editor" /> }));

import { WizardModal } from "../WizardModal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("WizardModal answer-to-brain prefill", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("prefills title, description, and decision brain type when launched from an answer", async () => {
    await act(async () => {
      root.render(
        <WizardModal
          isOpen
          onClose={vi.fn()}
          onSave={vi.fn(async () => undefined)}
          initialTitle="How should we stage migrations?"
          initialDescription="Always rehearse against PGlite before promoting to staging."
          initialBrainType="decision"
        />,
      );
    });

    const titleInput = document.body.querySelector<HTMLInputElement>('[data-testid="input-brain-title"]');
    const descTextarea = document.body.querySelector<HTMLTextAreaElement>('[data-testid="textarea-brain-description"]');
    expect(titleInput?.value).toBe("How should we stage migrations?");
    expect(descTextarea?.value).toBe("Always rehearse against PGlite before promoting to staging.");
    expect(document.body.textContent).toContain("Decision");
  });
});
