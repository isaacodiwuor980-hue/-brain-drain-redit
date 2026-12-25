/**
 * ExpertInterviewSidebar — the phase-3 interview UI (plan §5 phase 3).
 *
 * A collapsible creation flow that runs an interview against ONE draft
 * session and ONE validator (shared with the manual path). Modes:
 *
 *   Interview — capture the transcript, see the interviewer's next question
 *               (model-free stub), turn the expert's own sentences into
 *               editable ghost proposals, one-tap confirm/reject.
 *   Refine    — the validator's gap questions ("what did you forget?") with
 *               inline fixes: wire missing YES/NO branches, pick a root,
 *               author nodes by hand.
 *   Manual    — a plain list editor over the same draft: edit text, rewire
 *               branches, delete (reject), set root, add nodes.
 *
 * Every change is undoable, logged in a visible changelog, and the save is
 * refused while ghost proposals are unresolved or validator errors remain.
 * Release-gated: only mounted when isExpertInterviewAvailable() is true.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BrainData } from "@/lib/types";
import { useTimeout } from "@/hooks/use-timeout";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, Bot, Check, Eye, FileText, History, MessagesSquare, Pencil, Redo2, Trash2, Undo2, Upload, X } from "lucide-react";
import { gapQuestionsFor } from "@/lib/expert/gap-questions";
import { stubInterviewer } from "@/lib/expert/interviewer-port";
import { buildBrainFromDraft } from "@/lib/expert/draft-to-brain";
import { isExpertInterviewAvailable } from "@/lib/expert/release-gate";
import type { DraftResult, DraftSession, NodeInput } from "@/lib/expert/draft-session";
import {
  addTranscriptFile,
  addTranscriptText,
  createSidebarSession,
  expertUpsertNode,
  MAX_CASES,
  MAX_INTAKE_BYTES,
  MIN_CASES_FOR_CLAIM,
  rejectNode,
  replayCases,
  resolveGhost,
  saveDraft,
  setRoot,
  undo,
  redo,
  type GhostAction,
  type ReplayCase,
} from "@/lib/expert/interview-flow";
import { suggestFromTranscript } from "@/lib/expert/rule-based-interviewer";

export type SidebarMode = "interview" | "refine" | "manual";

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  /** Device owner id from the app shell; never trusted as authority. */
  ownerId: string | null;
  /** Same sink the wizard uses (saveBrainData). */
  onSave: (data: BrainData) => Promise<void>;
}

const nodeToInput = (n: NodeInput): NodeInput => ({
  id: n.id,
  node_type: n.node_type,
  ...(n.question_text !== undefined ? { question_text: n.question_text } : {}),
  ...(n.if_true_node_id !== undefined ? { if_true_node_id: n.if_true_node_id } : {}),
  ...(n.if_false_node_id !== undefined ? { if_false_node_id: n.if_false_node_id } : {}),
  ...(n.result_text !== undefined ? { result_text: n.result_text } : {}),
  ...(n.next_steps !== undefined ? { next_steps: n.next_steps } : {}),
});

export function InterviewSidebarBody({
  ownerId,
  onSave,
  onDiscard,
  onUnsavedChange,
  initialSession,
}: {
  ownerId: string | null;
  onSave: (data: BrainData) => Promise<void>;
  /** Called when the expert closes with nothing worth keeping. */
  onDiscard: () => void;
  /** Reports whether closing would discard real work (drives the confirm dialog). */
  onUnsavedChange?: (hasUnsaved: boolean) => void;
  initialSession?: DraftSession;
}) {
  const [session, setSession] = useState<DraftSession>(
    () => initialSession ?? createSidebarSession(ownerId ?? "local-device"),
  );
  const [mode, setMode] = useState<SidebarMode>("interview");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [transcriptText, setTranscriptText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [interviewerQuestion, setInterviewerQuestion] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editType, setEditType] = useState<"question" | "outcome">("outcome");
  const [showLog, setShowLog] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [replayList, setReplayList] = useState<ReplayCase[]>([]);
  const [draftReplayAnswers, setDraftReplayAnswers] = useState<Record<string, boolean>>({});
  const [draftExpectedOutcomeId, setDraftExpectedOutcomeId] = useState("");
  const replaySeqRef = useRef(0);
  const { schedule: scheduleDiscard } = useTimeout();

  const meta = useMemo(
    () => ({
      id: "draft-preview",
      title: title.trim() || "Untitled brain",
      category: category.trim(),
      description: description.trim(),
      created_at: 0,
    }),
    [title, category, description],
  );

  const build = useMemo(() => buildBrainFromDraft(session, meta), [session, meta]);
  const gaps = useMemo(() => gapQuestionsFor(build.brain, build.nodes), [build]);
  const pending = useMemo(
    () => session.order.map((id) => session.nodes[id]).filter((n) => n?.status === "pending"),
    [session],
  );
  const confirmedNodes = build.nodes;
  const confirmedQuestions = useMemo(
    () => confirmedNodes.filter((n) => n.node_type === "question"),
    [confirmedNodes],
  );
  const confirmedOutcomes = useMemo(
    () => confirmedNodes.filter((n) => n.node_type === "outcome"),
    [confirmedNodes],
  );
  const replaySummary = useMemo(
    () => replayCases(build.brain, build.nodes, replayList),
    [build.brain, build.nodes, replayList],
  );

  const note = (message: string) => setStatus(message);

  /** Applies a raw DraftResult: replaces the session or surfaces the rejection. */
  const applyResult = (r: DraftResult, successMessage: string): void => {
    // `=== true` instead of truthiness: the project compiles without
    // strictNullChecks, where truthiness checks do not narrow the union.
    if (r.ok === true) {
      setSession(r.session);
      if (successMessage) note(successMessage);
    } else {
      note(`That change was not allowed (${r.reason}) — nothing was modified.`);
    }
  };

  const handleAddTranscript = () => {
    const r = addTranscriptText(session, transcriptText);
    if (r.ok === true) {
      setSession(r.session);
      setTranscriptText("");
      note(`Added ${r.value} snippet${r.value === 1 ? "" : "s"} to the transcript.`);
    } else {
      note(r.errors.join(" · ") || "Nothing could be added from that text.");
    }
  };

  const handleImportTranscriptFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file) return;
    let content = "";
    if (file.size > 0 && file.size <= MAX_INTAKE_BYTES) {
      try {
        content = await file.text();
      } catch {
        note(`Could not read ${file.name}.`);
        return;
      }
    }
    const r = addTranscriptFile(session, {
      filename: file.name,
      byteLength: file.size,
      content,
    });
    if (r.ok === true) {
      setSession(r.session);
      note(`Imported ${r.value} snippet${r.value === 1 ? "" : "s"} from ${file.name}.`);
    } else {
      note(r.errors.join(" · ") || `Could not import ${file.name}.`);
    }
  };

  const handleAddReplayCase = () => {
    const targetOutcome = draftExpectedOutcomeId || confirmedOutcomes[0]?.id || "";
    if (!targetOutcome) {
      note("Confirm at least one outcome before adding a replay case.");
      return;
    }
    if (replayList.length >= MAX_CASES) {
      note(`Replay validation is capped at ${MAX_CASES} cases.`);
      return;
    }
    const nextCase: ReplayCase = {
      id: `case-${++replaySeqRef.current}`,
      answers: { ...draftReplayAnswers },
      expectedOutcomeId: targetOutcome,
    };
    setReplayList((prev) => [...prev, nextCase]);
    setDraftReplayAnswers({});
  };

  const handleSuggest = () => {
    const r = suggestFromTranscript(session, Date.now());
    setSession(r.session);
    note(
      r.proposed.length === 0
        ? "No new suggestions — every sentence you spoke is already a node."
        : `Drafted ${r.proposed.length} suggestion${r.proposed.length === 1 ? "" : "s"} from your own words. Edit and confirm them below.`,
    );
  };

  const askInterviewer = async () => {
    const turn = await stubInterviewer.nextTurn({ transcript: session.transcript, gaps });
    setInterviewerQuestion(turn.kind === "ask" ? turn.question : null);
    if (turn.kind === "done") note("The interviewer has no more structural questions.");
  };

  const handleGhostAction = (action: GhostAction) => {
    const label =
      action.kind === "edit"
        ? "Ghost updated and confirmed — it is locked from AI overwrites now."
        : action.kind === "confirm"
          ? "Confirmed."
          : "Rejected — it will not be built.";
    // Event handler, not render — the timestamp feeds the audit log.
    // eslint-disable-next-line react-hooks/purity
    const r = resolveGhost(session, action, Date.now());
    if (r.ok === true) {
      setSession(r.session);
      setEditingId(null);
      note(label);
    } else {
      note(r.errors.join(" · "));
    }
  };

  const startEditing = (node: NodeInput & { status: string }) => {
    setEditingId(node.id);
    setEditText((node.question_text ?? node.result_text ?? "").trim());
    setEditType(node.node_type);
  };

  const saveEdit = () => {
    if (!editingId) return;
    const existing = session.nodes[editingId];
    if (!existing) return;
    const input: NodeInput =
      editType === "question"
        ? { id: editingId, node_type: "question", question_text: editText.trim() }
        : { id: editingId, node_type: "outcome", result_text: editText.trim() };
    handleGhostAction({ kind: "edit", input });
  };

  const handleBranchSelect = (nodeId: string, branch: "yes" | "no", target: string) => {
    const node = session.nodes[nodeId];
    if (!node) return;
    applyResult(
      expertUpsertNode(
        session,
        {
          ...nodeToInput(node),
          ...(branch === "yes" ? { if_true_node_id: target || null } : { if_false_node_id: target || null }),
        },
        // Event handler, not render — the timestamp feeds the audit log.
        // eslint-disable-next-line react-hooks/purity
        Date.now(),
      ),
      "Branch saved.",
    );
  };

  const handleAuthor = (kind: "question" | "outcome", text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const id = `x-${Math.random().toString(36).slice(2, 8)}`;
    const input: NodeInput =
      kind === "question"
        ? { id, node_type: "question", question_text: trimmed }
        : { id, node_type: "outcome", result_text: trimmed };
    applyResult(expertUpsertNode(session, input, Date.now()), "Node added and confirmed.");
  };

  const attemptSave = async () => {
    const attempt = saveDraft(session, { title, category, description }, crypto.randomUUID());
    if (attempt.ok === false) {
      note(attempt.blockers.join(" "));
      return;
    }
    setIsSaving(true);
    try {
      await onSave(attempt.data);
      setSaved(true);
      note("Brain saved from the interview.");
      scheduleDiscard(onDiscard, 600);
    } catch (err: unknown) {
      note(err instanceof Error ? err.message : "Could not save to local storage.");
    } finally {
      setIsSaving(false);
    }
  };

  const dirty =
    title.trim() !== "" ||
    category.trim() !== "" ||
    description.trim() !== "" ||
    session.transcript.length > 0 ||
    session.order.length > 0 ||
    replayList.length > 0;
  const canSave = build.summary.errors === 0 && build.pendingCount === 0 && session.order.length > 0 && !saved;

  // Mount-sync of the derived dirty flag to the parent's close-guard (parent
  // state from a child effect — same pattern as Dashboard's flag sync).
  useEffect(() => {
    onUnsavedChange?.(dirty && !saved);
  }, [dirty, saved, onUnsavedChange]);

  const modeButton = (value: SidebarMode, label: string, icon: typeof MessagesSquare) => {
    const Icon = icon;
    const active = mode === value;
    return (
      <button
        key={value}
        data-testid={`mode-${value}`}
        onClick={() => setMode(value)}
        className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-[12px] transition-colors ${
          active ? "bg-primary/10 text-primary border border-primary/30" : "text-muted-foreground hover:bg-muted/50"
        }`}
      >
        <Icon className="w-4 h-4" />
        <span>{label}</span>
      </button>
    );
  };

  const branchSelect = (nodeId: string, branch: "yes" | "no", current: string | null | undefined) => (
    <select
      data-testid={`branch-${branch}-${nodeId}`}
      value={current ?? ""}
      onChange={(e) => handleBranchSelect(nodeId, branch, e.target.value)}
      className="h-8 text-xs rounded-[10px] border border-border/60 bg-background px-2"
    >
      <option value="">{branch === "yes" ? "YES →" : "NO →"} nothing yet</option>
      {confirmedNodes
        .filter((n) => n.id !== nodeId)
        .map((n) => (
          <option key={n.id} value={n.id}>
            {(n.question_text ?? n.result_text ?? n.id).slice(0, 60)}
          </option>
        ))}
    </select>
  );

  return (
    <div className="flex flex-col gap-4 max-w-3xl mx-auto w-full">
      {/* Mode tabs */}
      <div className="flex gap-2">
        {modeButton("interview", "Interview", MessagesSquare)}
        {modeButton("refine", "Refine", Eye)}
        {modeButton("manual", "Manual", Pencil)}
      </div>

      {status && (
        <p data-testid="sidebar-status" className="text-xs text-muted-foreground bg-muted/30 border border-border/50 rounded-[12px] px-3 py-2">
          {status}
        </p>
      )}

      {/* ── Interview mode ── */}
      {mode === "interview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Brain title</Label>
              <Input data-testid="input-interview-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g., Walk-in triage" className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Tags</Label>
              <Input data-testid="input-interview-category" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Health, Triage" className="h-9" />
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">What does this brain help decide?</Label>
            <Input data-testid="input-interview-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line on the decision." className="h-9" />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs flex items-center gap-1"><FileText className="w-3 h-3" /> Transcript — paste what you said</Label>
              <span className="text-[10px] text-muted-foreground">[expert] · [interviewer] · [source file.pdf p12]</span>
            </div>
            <Textarea
              data-testid="textarea-transcript"
              value={transcriptText}
              onChange={(e) => setTranscriptText(e.target.value)}
              placeholder={"[interviewer] Walk me through the first thing you check.\n[expert] If the patient is not breathing, I start the emergency protocol."}
              className="min-h-[90px] font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" data-testid="button-add-transcript" onClick={handleAddTranscript}>
                Add to transcript
              </Button>
              <Button size="sm" variant="outline" data-testid="button-suggest" onClick={handleSuggest}>
                <Bot className="w-3.5 h-3.5 mr-1" /> Draft from my words
              </Button>
              <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-input bg-background hover:bg-accent hover:text-accent-foreground text-xs font-medium cursor-pointer">
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Import file (.txt/.md/.json)</span>
                <input
                  type="file"
                  data-testid="input-transcript-file"
                  accept=".txt,.md,.markdown,.json"
                  className="sr-only"
                  onChange={(e) => void handleImportTranscriptFile(e)}
                />
              </label>
            </div>
          </div>

          <div className="flex items-start gap-2 bg-primary/5 border border-primary/20 rounded-[14px] p-3">
            <Bot className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div className="flex-1">
              <p data-testid="interviewer-question" className="text-sm">
                {interviewerQuestion ?? "The interviewer asks the validator's gap questions — press Ask."}
              </p>
              <Button size="sm" variant="ghost" className="mt-1 h-7 text-xs" data-testid="button-ask-interviewer" onClick={askInterviewer}>
                Ask the interviewer
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Ghost proposals (interview + refine modes) ── */}
      {mode !== "manual" && pending.length > 0 && (
        <div className="space-y-2">
          <Label className="text-xs flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-amber-500" /> Ghost proposals — {pending.length} waiting for you
          </Label>
          {pending.map((node) => (
            <div key={node.id} data-testid={`ghost-${node.id}`} className="border border-dashed border-amber-500/40 bg-amber-500/5 rounded-[14px] p-3 space-y-2">
              {editingId === node.id ? (
                <div className="space-y-2">
                  <select
                    data-testid="edit-type"
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as "question" | "outcome")}
                    className="h-8 text-xs rounded-[10px] border border-border/60 bg-background px-2"
                  >
                    <option value="question">Question</option>
                    <option value="outcome">Outcome</option>
                  </select>
                  <Textarea data-testid="edit-text" value={editText} onChange={(e) => setEditText(e.target.value)} className="min-h-[60px] text-sm" />
                  <div className="flex gap-2">
                    <Button size="sm" data-testid="button-save-edit" onClick={saveEdit}>Save & confirm</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-sm">
                    <span className="text-[10px] uppercase tracking-wide text-amber-600 mr-2">
                      {node.node_type === "question" ? "Question" : "Outcome"} · AI draft
                    </span>
                    {node.question_text ?? node.result_text}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    Evidence: "{session.transcript.find((t) => t.id === node.evidenceSnippetIds[0])?.text.slice(0, 80) ?? ""}…"
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" data-testid={`button-confirm-${node.id}`} onClick={() => handleGhostAction({ kind: "confirm", nodeId: node.id })}>
                      <Check className="w-3.5 h-3.5 mr-1" /> Confirm
                    </Button>
                    <Button size="sm" variant="outline" data-testid={`button-edit-${node.id}`} onClick={() => startEditing(node)}>
                      <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
                    </Button>
                    <Button size="sm" variant="ghost" data-testid={`button-reject-${node.id}`} onClick={() => handleGhostAction({ kind: "reject", nodeId: node.id })}>
                      <X className="w-3.5 h-3.5 mr-1" /> Reject
                    </Button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ── Refine mode ── */}
      {mode === "refine" && (
        <div className="space-y-3">
          <Label className="text-xs">What did you forget? (from the validator)</Label>
          {gaps.length === 0 && <p className="text-sm text-muted-foreground">No structural gaps — the tree is complete.</p>}
          {gaps.map((g, i) => (
            <div key={`${g.code}-${g.nodeId ?? "root"}-${i}`} data-testid={`gap-${g.code}`} className="border border-border/50 rounded-[14px] p-3 space-y-2">
              <p className="text-sm">{g.question}</p>
              {g.code === "missing-branch" && g.nodeId && session.nodes[g.nodeId] && (
                <div className="flex flex-wrap gap-2">
                  {branchSelect(g.nodeId, "yes", session.nodes[g.nodeId]?.if_true_node_id)}
                  {branchSelect(g.nodeId, "no", session.nodes[g.nodeId]?.if_false_node_id)}
                </div>
              )}
              {g.code === "no-root" && (
                <select
                  data-testid="root-picker"
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    applyResult(setRoot(session, e.target.value, Date.now()), "Root set.");
                  }}
                  className="h-8 text-xs rounded-[10px] border border-border/60 bg-background px-2"
                >
                  <option value="">Pick the first question…</option>
                  {confirmedNodes
                    .filter((n) => n.node_type === "question")
                    .map((n) => (
                      <option key={n.id} value={n.id}>{n.question_text?.slice(0, 60) ?? n.id}</option>
                    ))}
                </select>
              )}
              {g.code !== "missing-branch" && g.code !== "no-root" && (
                <Button size="sm" variant="outline" onClick={() => setMode("manual")}>Fix in Manual mode</Button>
              )}
            </div>
          ))}

          {/* Case replay validation against past decisions */}
          <div data-testid="replay-validation-panel" className="border border-border/60 rounded-[14px] p-3 space-y-3 bg-muted/20">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs font-semibold">Replay against past cases</Label>
              <span className="text-[11px] text-muted-foreground" data-testid="replay-summary-badge">
                {replaySummary.total === 0
                  ? "No cases added"
                  : `${replaySummary.matches}/${replaySummary.total} match (${Math.round((replaySummary.agreement ?? 0) * 100)}%)`}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">{replaySummary.note}</p>

            {confirmedOutcomes.length === 0 ? (
              <p className="text-xs text-muted-foreground">Confirm at least one outcome node to check past cases.</p>
            ) : (
              <div className="space-y-2">
                {confirmedQuestions.length > 0 && (
                  <div className="space-y-1.5">
                    {confirmedQuestions.map((q) => {
                      const currentAnswer = draftReplayAnswers[q.id];
                      return (
                        <div key={q.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="truncate max-w-[320px]">{q.question_text ?? q.id}</span>
                          <div className="flex gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant={currentAnswer === true ? "default" : "outline"}
                              className="h-6 px-2 text-[11px]"
                              onClick={() => setDraftReplayAnswers((prev) => ({ ...prev, [q.id]: true }))}
                            >
                              YES
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={currentAnswer === false ? "default" : "outline"}
                              className="h-6 px-2 text-[11px]"
                              onClick={() => setDraftReplayAnswers((prev) => ({ ...prev, [q.id]: false }))}
                            >
                              NO
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Expected outcome"
                    data-testid="select-replay-outcome"
                    value={draftExpectedOutcomeId || confirmedOutcomes[0]?.id || ""}
                    onChange={(e) => setDraftExpectedOutcomeId(e.target.value)}
                    className="h-8 text-xs rounded-[10px] border border-border/60 bg-background px-2 flex-1 min-w-[160px]"
                  >
                    {confirmedOutcomes.map((o) => (
                      <option key={o.id} value={o.id}>
                        Expected: {(o.result_text ?? o.id).slice(0, 60)}
                      </option>
                    ))}
                  </select>
                  <Button type="button" size="sm" variant="outline" data-testid="button-add-replay-case" onClick={handleAddReplayCase}>
                    Add case
                  </Button>
                </div>

                {replayList.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {!replaySummary.sufficient && (
                      <p className="text-[11px] text-amber-600" data-testid="replay-sample-warning">
                        Collect at least {MIN_CASES_FOR_CLAIM} past cases before relying on agreement ({replaySummary.total}/{MIN_CASES_FOR_CLAIM}).
                      </p>
                    )}
                    <ul className="space-y-1 text-xs">
                      {replaySummary.results.map((res) => (
                        <li key={res.caseId} className="flex items-center justify-between gap-2 rounded-md border border-border/40 bg-background px-2 py-1">
                          <span>
                            <strong className="uppercase">{res.status}</strong>
                            {res.reason ? ` (${res.reason})` : ""}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-1.5 text-[11px]"
                            onClick={() => setReplayList((prev) => prev.filter((item) => item.id !== res.caseId))}
                          >
                            Remove
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Manual mode ── */}
      {mode === "manual" && (
        <div className="space-y-3">
          <Label className="text-xs flex items-center gap-1"><Pencil className="w-3 h-3" /> Manual edit — same draft, same validator</Label>
          {confirmedNodes.length === 0 && <p className="text-sm text-muted-foreground">No confirmed nodes yet.</p>}
          {confirmedNodes.map((node) => (
            <div key={node.id} data-testid={`manual-${node.id}`} className="border border-border/50 rounded-[14px] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{node.node_type}</span>
                <div className="flex items-center gap-2">
                  <label className="text-[10px] flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="manual-root"
                      data-testid={`root-radio-${node.id}`}
                      checked={build.brain.root_node_id === node.id}
                      onChange={() => applyResult(setRoot(session, node.id, Date.now()), "Root set.")}
                    />
                    root
                  </label>
                  <Button size="sm" variant="ghost" data-testid={`delete-${node.id}`} onClick={() => applyResult(rejectNode(session, node.id, Date.now()), "Node rejected — it will not be built.")}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
              <Input
                data-testid={`text-${node.id}`}
                value={node.question_text ?? node.result_text ?? ""}
                onChange={(e) =>
                  applyResult(
                    expertUpsertNode(
                      session,
                      node.node_type === "question"
                        ? { id: node.id, node_type: "question", question_text: e.target.value }
                        : { id: node.id, node_type: "outcome", result_text: e.target.value },
                      Date.now(),
                    ),
                    "",
                  )
                }
                className="h-9 text-sm"
                placeholder={node.node_type === "question" ? "Question text" : "Outcome text"}
              />
              {node.node_type === "question" && (
                <div className="flex flex-wrap gap-2">
                  {branchSelect(node.id, "yes", node.if_true_node_id)}
                  {branchSelect(node.id, "no", node.if_false_node_id)}
                </div>
              )}
            </div>
          ))}
          <ManualAddRow onAdd={handleAuthor} />
        </div>
      )}

      {/* ── Footer: changelog, undo, save ── */}
      <div className="border-t border-border/50 pt-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" data-testid="button-undo" onClick={() => applyResult(undo(session, Date.now()), "Undone.")} disabled={session.undoStack.length === 0}>
            <Undo2 className="w-3.5 h-3.5" />
          </Button>
          <Button size="sm" variant="outline" data-testid="button-redo" onClick={() => applyResult(redo(session, Date.now()), "Redone.")} disabled={session.redoStack.length === 0}>
            <Redo2 className="w-3.5 h-3.5" />
          </Button>
          <Button size="sm" variant="ghost" data-testid="button-changelog" onClick={() => setShowLog((v) => !v)}>
            <History className="w-3.5 h-3.5 mr-1" /> Changelog ({session.log.length})
          </Button>
          <span data-testid="pending-count" className="text-xs text-muted-foreground ml-auto">
            {pending.length > 0 ? `${pending.length} ghost${pending.length === 1 ? "" : "s"} waiting` : `${confirmedNodes.length} confirmed node${confirmedNodes.length === 1 ? "" : "s"}`}
          </span>
        </div>

        {showLog && (
          <ul data-testid="changelog-list" className="text-[11px] text-muted-foreground space-y-0.5 max-h-32 overflow-y-auto">
            {session.log.slice(-20).reverse().map((entry, i) => (
              <li key={`${entry.at}-${i}`}>
                {new Date(entry.at).toLocaleTimeString()} · {entry.actor}: {entry.action}
                {entry.nodeId ? ` (${entry.nodeId})` : ""}
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between">
          <Button variant="ghost" onClick={onDiscard} className="text-muted-foreground">Close</Button>
          <Button data-testid="button-interview-save" onClick={attemptSave} disabled={!canSave || isSaving} className="bg-primary text-primary-foreground">
            {isSaving ? "⏳ Saving..." : saved ? "Saved ✓" : "Save brain from interview"}
          </Button>
        </div>
        {!canSave && !saved && dirty && session.order.length > 0 && (build.summary.errors > 0 || build.pendingCount > 0) && (
          <p className="text-[11px] text-muted-foreground">Saving unlocks once ghost proposals are resolved and validator errors are fixed.</p>
        )}
      </div>
    </div>
  );
}

function ManualAddRow({ onAdd }: { onAdd: (kind: "question" | "outcome", text: string) => void }) {
  const [kind, setKind] = useState<"question" | "outcome">("question");
  const [text, setText] = useState("");
  return (
    <div className="flex flex-wrap gap-2 items-center border border-dashed border-border/60 rounded-[14px] p-3">
      <select value={kind} onChange={(e) => setKind(e.target.value as "question" | "outcome")} className="h-9 text-xs rounded-[10px] border border-border/60 bg-background px-2">
        <option value="question">Question</option>
        <option value="outcome">Outcome</option>
      </select>
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type it exactly as you would say it" className="h-9 flex-1 min-w-[160px]" />
      <Button size="sm" variant="outline" onClick={() => { onAdd(kind, text); setText(""); }}>
        Add
      </Button>
    </div>
  );
}

export function ExpertInterviewSidebar({ isOpen, onClose, ownerId, onSave }: SidebarProps) {
  const [sessionKey, setSessionKey] = useState(0);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  if (!isExpertInterviewAvailable()) {
    // Hard interlock: the sidebar must not exist as a reachable surface while
    // the release gate is off. This is a source-level guard, not a flag.
    return null;
  }

  const closeForGood = () => {
    setSessionKey((k) => k + 1); // reset the draft on close
    setHasUnsaved(false);
    setConfirmClose(false);
    onClose();
  };
  /** Every close path (button, ESC, outside click) funnels through here. */
  const requestClose = () => {
    if (hasUnsaved) {
      setConfirmClose(true);
    } else {
      closeForGood();
    }
  };

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) requestClose(); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] bg-card border-border/50 flex flex-col p-6 overflow-y-auto gap-4" data-testid="expert-interview-sidebar">
          <div className="flex items-center gap-2">
            <Bot className="w-5 h-5 text-primary" />
            <h2 className="text-base font-semibold">Brain interview</h2>
            <span className="text-[10px] text-muted-foreground ml-auto">You are the author — AI only proposes</span>
          </div>
          <InterviewSidebarBody
            key={sessionKey}
            ownerId={ownerId}
            onSave={onSave}
            onDiscard={requestClose}
            onUnsavedChange={setHasUnsaved}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this interview draft?</AlertDialogTitle>
            <AlertDialogDescription>
              You have transcript or node work that has not been saved as a brain. Closing now permanently discards it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmClose(false)}>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={closeForGood}
            >
              Discard draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
