#!/usr/bin/env bash
# Owner-only: purge upload/ artifacts from the histories the arena sweep could
# not touch (main + arena/* + open-PR branches). Run ONLY when no other Arena
# sessions are active — this force-pushes rewritten history to branches other
# sessions own. See docs/HISTORY_SWEEP_RESULT_2026-12-18.md and the runbook
# docs/SECRET_ROTATION_AND_HISTORY_SWEEP_RUNBOOK_2026-12-18.md.
#
# Prerequisites:
#   1. Rotate ALL credentials found in the leaked paste FIRST (mandatory —
#      the repo is public; treat every secret in that history as compromised).
#   2. pip install git-filter-repo
#   3. A fresh clone with push access:
#        git clone https://github.com/isaacodiwuor980-hue/-brain-drain-redit.git sweep-work
#        cd sweep-work
set -euo pipefail

REPO_DIR="${1:-.}"
cd "$REPO_DIR"

echo ">>> Refs BEFORE (save this list for recovery):"
git ls-remote origin "refs/heads/*" | tee /tmp/sweep-recovery-$(date +%Y%m%d-%H%M%S).txt

echo ">>> Rewriting history to drop upload/ and the leaked paste filenames..."
# Invert-paths removes upload/ entirely; the paste filename pattern is removed
# wherever it leaked outside upload/ (never open those files).
git filter-repo --force \
  --path upload/ --invert-paths \
  --path-glob '*Pasted Content*' --invert-paths

echo ">>> Force-pushing every rewritten ref..."
git push origin --force --all
git push origin --force --tags

echo ">>> Verification loop (must print NOTHING on every ref):"
git fetch origin --prune
for ref in $(git for-each-ref --format='%(refname)' refs/remotes/origin); do
  hits=$(git log --oneline "$ref" -- upload/ '*Pasted Content*' | wc -l)
  if [ "$hits" -ne 0 ]; then echo "RESIDUE on $ref: $hits commit(s)"; fi
done
echo ">>> GitHub-side check (ARTIFACTS REMAIN until GitHub runs GC; 404s here"
echo "    mean the objects are unreachable and will expire):"
echo "    gh api repos/isaacodiwuor980-hue/-brain-drain-redit/commits/<sha-from-recovery-map>"

echo ">>> DONE. Rotate credentials if not already done. Ask GitHub Support to"
echo "    run git gc / expire unreachable objects if the artifacts must leave"
echo "    the server object store immediately."
