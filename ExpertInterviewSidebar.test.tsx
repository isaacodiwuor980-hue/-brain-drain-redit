/** @vitest-environment happy-dom */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { InterviewSidebarBody } from "./ExpertInterviewSidebar";
import { createDraftSession } from "./lib/expert/draft-session";
import { proposeNode, addSnippet } from "./lib/expert/draft-session";

function seededSession() {
  let s = createDraftSession("draft", "owner-1");
  const e1 = addSnippet(s, { id: "t1", speaker: "expert", text: "Always check urgency first." }, 1);
  if (!e1.ok) throw new Error("seed failed");
  s = e1.session;
  const p = proposeNode(s, { id: "sug-t1", node_type: "outcome", result_text: "Check urgency first." }, ["t1"], 1);
  if (!p.ok) throw new Error("seed failed");
  return p.session;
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
});
