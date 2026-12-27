# Expert interview recording kit

**How to capture a real expert session so it can flow through the interview
pipeline** (docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md §5,
phases 2–4). Read the data policy in §7 of the plan first: consent before
recording, no patient or personal data, transcripts deleted with account
erasure.

## 1. Before the interview

1. **Consent script** — read this to the expert and record their yes:
   > "I'd like to record how you make these decisions so other people can
   > benefit. The recording and transcript stay on our infrastructure, are
   > never used to train anything without your separate written opt-in, and
   > are deleted whenever you ask or when your account is erased. Please
   > don't mention real patients' names or identifying details — describe
   > the case pattern, not the person. Do you agree?"
2. **Pick one decision** the expert actually makes repeatedly. One brain =
   one decision ("walk-in triage", "will this laptop boot", "approve or
   escalate this budget line"). Don't mix decisions in one session.
3. **Bring the source material** they consult (protocol PDFs, policy pages).
   Each quoted document becomes a `[source …]` line with a page anchor.

## 2. Record

Audio is fine; what matters is the transcript. Ask open questions and then
shut up:

- "Walk me through the last one you did."
- "What is the first thing you check?"
- "And if it's X, what then? And if it's NOT X?"
- "When did this rule fail you? What did you do that time?"
- "Is there a case you'd recognise instantly but can't explain?" (→ this
  becomes a judgment note, not a fake rule)

## 3. Transcribe into the import format

One utterance per line, tagged speaker first:

```
# interview: walk-in triage, recorded 2026-12-17, expert: RN (name withheld)
## case: case-2026-01-04

[interviewer] Walk me through the first thing you check.
[expert] If the patient is not breathing on their own, I go straight to the
emergency protocol and call the resuscitation team.
[source triage-protocol.pdf p12] Breathing but unresponsive patients require
physician escalation.
```

Rules:

| Rule | Why |
|---|---|
| Tags: `[expert]`, `[interviewer]`, `[source <file|url> p<page>]` | Mislabelled speech must fail loudly — it would poison the evidence rule. |
| `#` lines are comments; `## case: <id>` records the case reference | Replay validation ties cases to transcripts. |
| Expert words only in `[expert]` — never the interviewer's suggestions | The AI may only cite what the expert actually said. |
| No names, no patient identifiers | Data policy. Describe patterns, not people. |
| One utterance per line — never split a sentence across lines | The parser is line-based by design so evidence anchors stay precise; a wrapped sentence would become two snippets. |

The parser (`lib/expert/transcript-parse.ts`) rejects unknown speakers,
empty lines with tags, and oversized utterances instead of guessing.

## 4. Run the offline lint

Before opening the app, lint the transcript file:

```
npx tsx scripts/expert/import-interview.ts path/to/interview.txt
```

It prints per-speaker counts and every parse error with line numbers. A
transcript with zero errors is safe to import.

## 5. Import into the interview sidebar

Library → **+ Create → Brain Interview** (or `/library?create=interview`):

1. Paste the transcript block into **Transcript** → *Add to transcript*.
2. **Draft from my words** turns each uncited expert sentence into an
   editable ghost proposal (questions for "?", outcomes otherwise). This is
   a deterministic rule, not a model — phase 4 swaps in a self-hosted model
   behind `InterviewerPort` without changing this UI.
3. Confirm / edit / reject every ghost. Confirmed ghosts are locked from AI
   overwrite forever.
4. **Refine** mode asks the validator's gap questions ("what happens if
   YES…?"). Wire the branches, pick the root.
5. **Manual** mode is a plain editor over the same draft.
6. **Save brain from interview** refuses while ghosts are unresolved or
   validator errors remain — that is the gate, not a suggestion.

The changelog (footer) records every action: `ai: propose_node`,
`expert: confirm_node`, `expert: undo`, … Export it with the brain.

## 6. Validate against real cases (replay)

A saved brain is a claim. Test it on **10+ real past cases** the expert
decided but that were not used to build it. For each case record:

```json
{ "id": "c1", "answers": { "q1": true, "q2": false }, "expectedOutcomeId": "o3" }
```

`answers` = the expert's real answers (true = YES), `expectedOutcomeId` =
the outcome the expert actually chose. Run them through the replay runner:

```
npx tsx scripts/expert/replay-cases.ts <brain.json> <cases.json>
```

`brain.json` is the saved brain (either the `{ "brain": …, "nodes": […] }`
shape or `{ "root_node_id": …, "nodes": […] }`); `cases.json` is the array
above. The report lists every case (match / mismatch / incomplete /
invalid, with where the walk stopped), the agreement rate **on those cases
only**, whether the sample is large enough to rely on (≥
`MIN_CASES_FOR_CLAIM = 10`), and the honesty note. Store the case list with
the brain so the number stays reproducible.

## 7. What "done" means

- Transcript lint: 0 errors.
- Every ghost resolved (none pending).
- Validator: 0 errors (warnings reviewed).
- Replay: ≥ 10 real cases run; agreement reported with its limits.
- Judgment notes kept for anything the expert "just knows" — never forced
  into a made-up rule.
