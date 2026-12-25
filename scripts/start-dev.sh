#!/bin/bash
# Permanent dev server supervisor — auto-restarts on crash.
# Uses the direct tsx binary path (not npx) to avoid resolution delays.
# The infinite loop restarts the server within 3 seconds if it dies.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1

TXS_BIN="$REPO_ROOT/node_modules/.bin/tsx"
LOG_DIR="${LOG_DIR:-$REPO_ROOT/logs}"
mkdir -p "$LOG_DIR" 2>/dev/null || true

while true; do
  echo "[$(date)] Starting dev server..." >> "$LOG_DIR/dev-supervisor.log"
  PORT="${PORT:-3000}" NODE_ENV=development "$TXS_BIN" server.ts < /dev/null > "$LOG_DIR/dev.log" 2>&1
  EXIT_CODE=$?
  echo "[$(date)] Server exited (code $EXIT_CODE), restarting in 3s..." >> "$LOG_DIR/dev-supervisor.log"
  sleep 3
done
