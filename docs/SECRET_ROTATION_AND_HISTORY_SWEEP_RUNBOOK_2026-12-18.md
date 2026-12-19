# Secret rotation & history sweep runbook — 2026-12-18 (P0 / H-1)

**Status: PARTIALLY REMEDIATED. Act on the two urgent sections below.**

## What was exposed

The `upload/` directory (10 user-content files: 7 pasted-text captures including a
121 KB paste with 22 `password` / 16 `token` / 60 `supabase` pattern hits, plus 3
Facebook/Chrome screenshots) was committed to this repository and therefore
public on GitHub (`isaacodiwuor980-hue/-brain-drain-redit` is a **public** repo).
File contents are intentionally never reproduced in any document; the owner's
private review copy is at `~/upload-backup-2026-12-18/upload/` (outside Git).

## What is already done (2026-12-18)

1. `upload/` removed from the tree; `upload/` added to `.gitignore`.
2. History purged with `git filter-repo --path upload/ --invert-paths` on branch
   `arena/b631532c-brain-drain-redit` (commit `5f303df` = clean head, verified
   0 artifact objects) and force-pushed.
3. Local reflogs expired and objects pruned on that checkout.

## URGENT 1 — rotate credentials (do this first; assume exposed)

The artifacts were publicly reachable. Rotation is mandatory **regardless of any
history cleanup**, and any secret that ever appeared in the paste must be
considered compromised:

1. Supabase Dashboard → project → **Settings → API**:
   - rotate the **publishable/anon key** and the **service_role key**;
   - rotate the **JWT secret** (this invalidates outstanding sessions — do it
     in a maintenance window).
2. Update every deploy target that embeds these values (Render/Netlify env vars,
   `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   etc.) and redeploy.
3. Check the Supabase Auth user list for unexpected accounts and the audit logs
   for anomalous access since the artifacts were pushed (see commit dates).
4. If the paste contained any non-Supabase credentials (Google/Facebook app
   secrets, third-party API keys), rotate those too.

## URGENT 2 — sweep the published GitHub history

`arena/b631532c-brain-drain-redit` is clean, but as of 2026-12-18 **every other
remote branch (≈144, including `main`) still contains the artifacts in its
history** (5–7 git objects each: `upload/*`, `Pasted Content_*`, `Screenshot_*`).
Session constraints permitted force-pushing only the working branch, so the
remaining sweep is an owner operation. Two options:

### Option A — rewrite every branch (keeps all history)

```bash
git clone --mirror https://github.com/isaacodiwuor980-hue/-brain-drain-redit.git sweep-clone
cd sweep-clone
git filter-repo --path upload/ --invert-paths --force
# filter-repo strips the remote; re-add and push every rewritten ref:
git remote add origin https://github.com/isaacodiwuor980-hue/-brain-drain-redit.git
for ref in $(git for-each-ref --format='%(refname)' refs/heads/); do
  git push --force origin "$ref"
done
```

### Option B — delete stale branches first (recommended)

Most of the ≈144 branches are superseded `codex/*`/`fix/*`/`docs/*` iterations.
Deleting them shrinks the attack surface permanently and makes Option A a
one-branch operation for the survivors (`main` + actively used branches):

```bash
# Review first; this DELETES branches. Adjust the pattern to keep what matters.
git ls-remote --heads origin | awk '{print $2}' | sed 's|refs/heads/||' \
  | grep -E '^(codex/|fix/|test/|docs/|chore/|work/|feat/|audit/)' \
  | xargs -I{} git push origin --delete {}
# then run Option A for main + the kept branches.
```

After either option:

```bash
# Verify no ref reaches any artifact object (expect 0 everywhere):
for ref in $(git ls-remote --heads origin | awk '{print $2}' | sed 's|refs/heads/||'); do
  echo "$ref: $(git rev-list --objects origin/$ref | grep -c 'upload/\|Pasted Content\|Screenshot_2026')"
done
```

Then ask GitHub Support to purge cached views / dangling objects for the repo
(“Remove sensitive data”), and note that any **forks** made before the sweep
retain the blobs — contact fork owners or GitHub Support.

## URGENT 3 — destroy the backup after review

`~/upload-backup-2026-12-18/upload/` exists only so the owner can complete the
retention review and identify exactly which credentials to rotate. Once that is
done, delete it (`rm -rf ~/upload-backup-2026-12-18`). It must never enter Git.
