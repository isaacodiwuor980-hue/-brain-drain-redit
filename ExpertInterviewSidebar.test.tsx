/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { InterviewSidebarBody } from "./ExpertInterviewSidebar";
import { createDraftSession } from "./lib/expert/draft-session";
import { proposeNode, addSnippet, confirmNode, expertUpsertNode, setRoot as setDraftRoot } from "./lib/expert/draft-session";

function seededSession() {
  let s = createDraftSession("draft", "owner-1");
  const e1 = addSnippet(s, { id: "t1", speaker: "expert", text: "Always check urgency first." });
  if (!e1.ok) throw new Error("seed failed");
  s = e1.session;
  const p = proposeNode(s, { id: "sug-t1", node_type: "outcome", result_text: "Check urgency first." }, ["t1"], 1);
  if (!p.ok) throw new Error("seed failed");
  return p.session;
}

function readyToSaveSession() {
  let s = createDraftSession("draft", "owner-1");
  const e1 = addSnippet(s, { id: "t1", speaker: "expert", text: "Is it urgent?" });
  if (!e1.ok) throw new Error("seed failed");
  s = e1.session;
  for (const r of [
    proposeNode(s, { id: "o1", node_type: "outcome", result_text: "Act now." }, ["t1"], 1),
  ]) {
    if (!r.ok) throw new Error("propose o1 failed");
    s = r.session;
  }
  const c1 = confirmNode(s, "o1", 2);
  if (!c1.ok) throw new Error("confirm o1 failed");
  s = c1.session;
  const o2 = expertUpsertNode(s, { id: "o2", node_type: "outcome", result_text: "Wait." }, 3);
  if (!o2.ok) throw new Error("upsert o2 failed");
  s = o2.session;
  const q1 = expertUpsertNode(
    s,
    { id: "q1", node_type: "question", question_text: "Is it urgent?", if_true_node_id: "o1", if_false_node_id: "o2" },
    4,
  );
  if (!q1.ok) throw new Error("upsert q1 failed");
  s = q1.session;
  const rt = setDraftRoot(s, "q1", 5);
  if (!rt.ok) throw new Error("setRoot failed");
  return rt.session;
}

describe("InterviewSidebarBody (render)", () => {
  it("renders the three modes, the transcript box and the interviewer card", () => {
    const html = renderToString(
      <InterviewSidebarBody ownerId="owner-1" onSave={async () => {}} onDiscard={() => {}} />,
    );
    expect(html).toContain("mode-interview");
    expect(html).toContain("mode-refine");
    expect(html).toContain("mode-manual");
    expect(html).toContain("textarea-transcript");
    expect(html).toContain("button-ask-interviewer");
  });

  it("shows pending ghost proposals with confirm/edit/reject and a disabled save", () => {
    const html = renderToString(
      <InterviewSidebarBody
        ownerId="owner-1"
        onSave={async () => {}}
        onDiscard={() => {}}
        initialSession={seededSession()}
      />,
    );
    expect(html).toContain("ghost-sug-t1");
    expect(html).toContain("button-confirm-sug-t1");
    expect(html).toContain("button-edit-sug-t1");
    expect(html).toContain("button-reject-sug-t1");
    expect(html).toContain("AI draft");
    // Save is refused while a ghost is unresolved.
    const save = /<button[^>]*data-testid="button-interview-save"[^>]*>/.exec(html)?.[0] ?? "";
    expect(save).toContain("disabled");
    expect(html).toContain("1 ghost waiting");
  });

  it("cancels the delayed post-save close timer when unmounted before 600ms", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.useFakeTimers();
    const onDiscard = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <InterviewSidebarBody
            ownerId="owner-1"
            onSave={onSave}
            onDiscard={onDiscard}
            initialSession={readyToSaveSession()}
          />,
        );
      });
      const titleInput = container.querySelector('[data-testid="input-interview-title"]') as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          titleInput,
          "Urgency Guide",
        );
        titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const saveBtn = container.querySelector('[data-testid="button-interview-save"]') as HTMLButtonElement;
      await act(async () => {
        saveBtn.click();
      });
      expect(onSave).toHaveBeenCalledTimes(1);

      await act(async () => {
        root.unmount();
      });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(onDiscard).not.toHaveBeenCalled();
    } finally {
      container.remove();
      vi.useRealTimers();
    }
  });

  it("renders file import in Interview mode and runs interactive Replay validation in Refine mode", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <InterviewSidebarBody
            ownerId="owner-1"
            onSave={async () => {}}
            onDiscard={() => {}}
            initialSession={readyToSaveSession()}
          />,
        );
      });

      const fileInput = container.querySelector('[data-testid="input-transcript-file"]') as HTMLInputElement;
      expect(fileInput).toBeTruthy();
      expect(fileInput.getAttribute("accept")).toContain(".json");

      const refineBtn = container.querySelector('[data-testid="mode-refine"]') as HTMLButtonElement;
      await act(async () => {
        refineBtn.click();
      });

      const replayPanel = container.querySelector('[data-testid="replay-validation-panel"]');
      expect(replayPanel).toBeTruthy();
      expect(replayPanel?.textContent).toContain("Not a probability of truth");

      const yesButton = Array.from(replayPanel!.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "YES",
      ) as HTMLButtonElement;
      await act(async () => {
        yesButton.click();
      });

      const addCaseBtn = container.querySelector('[data-testid="button-add-replay-case"]') as HTMLButtonElement;
      await act(async () => {
        addCaseBtn.click();
      });

      const summaryBadge = container.querySelector('[data-testid="replay-summary-badge"]');
      expect(summaryBadge?.textContent).toContain("1/1 match (100%)");
      expect(container.querySelector('[data-testid="replay-sample-warning"]')?.textContent).toContain("1/10");
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
