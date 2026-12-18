# History Sweep — Verified Result (2026-12-18)

Owner-directed branch sweep ("do it carefully so that the achievement is
accurate"). Executed this session on `arena/b631532c-brain-drain-redit`.
This report is the verified residue — every number below was measured after
the operation, not estimated.

## What was deleted (verified)

- **122 stale branch refs deleted**, 0 failures, via
  `gh api -X DELETE repos/isaacodiwuor980-hue/-brain-drain-redit/git/refs/heads/<name>`
  (ref-pointer deletion only — no history was rewritten).
- Coverage: every `codex/*`, `fix/*` (non-PR), `feat/*`, `docs/*`, `test/*`,
  `work/*`, `chore/*`, `audit/*` ref on the remote.
- **Recovery map**: `docs/ref-sha-map-20261218.txt` records every deleted ref
  and its pre-deletion SHA. Any branch can be restored with
  `git update-ref refs/heads/<name> <sha>` + push, or
  `gh api -X POST .../git/refs` — the sweep is reversible.

## What was kept (by design)

| Ref set | Count | Why |
|---|---|---|
| `main` | 1 | protected |
| `arena/*` | 10 | other live sessions' work — out of scope |
| open-PR heads (`fix/owner-scoped-*`, `fix/postgrest-filter-injection-*`) | 4 | open pull requests must not break |

Verified final remote state: exactly those **15 refs** exist
(`git ls-remote` count before: 137 → after: 15).

## Verified residue (IMPORTANT — the achievement is partial by design)

Deleting ref pointers cuts those branches out of reachability, but the
artifact objects remain reachable through the histories that were NOT
rewritten. Measured residue (`git log -- upload/<ref>` per ref):

| Ref | Artifact commits remaining |
|---|---|
| `main` | 1 (`ef324da5`, 10 files incl. screenshots + leaked paste) |
| `arena/10f21561`, `arena/225ed64e`, `arena/7af7488e`, `arena/a54b5754`, `arena/d1e3e0d4` | 1 each |
| `arena/196df6ef`, `arena/1c672d4b`, `arena/31fccf00`, `arena/c63fd632` | 2 each |
| `arena/b631532c` (this session) | **0 — clean** (git-filter-repo earlier) |
| 4 open-PR `fix/*` heads | 1 each |

So **14 of the 15 remaining refs still carry the artifacts in their
history**. Fully purging them requires history rewriting (`git-filter-repo`)
on `main`, the 9 dirty `arena/*` branches, and the 4 PR branches — which is
owner-coordinated work (it rewrites other sessions' branches and force-pushes
`main`). `scripts/history-sweep-owner.sh` automates exactly that; run it when
no other sessions are active.

## Credential rotation — still MANDATORY

The repo is public and the leaked-paste file (`Pasted Content_*.txt`, never
opened) was in reachable history for days: every password/token/Supabase key
in it must be treated as compromised. Follow
`docs/SECRET_ROTATION_AND_HISTORY_SWEEP_RUNBOOK_2026-12-18.md` — rotation
first, then run the owner script, then the runbook's verification loop
(`git log --all -- upload/` must return empty on every ref).
