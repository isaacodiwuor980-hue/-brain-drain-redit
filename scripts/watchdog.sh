#!/bin/bash
# Permanent watchdog — restarts node forever. Uses setsid for full detachment.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1
LOG_DIR="${LOG_DIR:-$REPO_ROOT/logs}"
mkdir -p "$LOG_DIR" 2>/dev/null || true

pkill -f "node dist/server" 2>/dev/null
sleep 1
setsid bash -c '
  cd "$1" || exit 1
  LOG_FILE="$2"
  while true; do
    PORT="${PORT:-3000}" NODE_ENV=production node dist/server.cjs >>"$LOG_FILE" 2>&1
    echo "[$(date)] node exited ($?) — restarting in 1s" >>"$LOG_FILE"
    sleep 1
  done
' _ "$REPO_ROOT" "$LOG_DIR/bd-server.log" </dev/null >/dev/null 2>&1 &
exit 0
