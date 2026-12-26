#!/bin/bash
# Double-fork daemon — creates a true daemon that survives session cleanup.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1
pkill -f "node dist/server.cjs" 2>/dev/null
sleep 1

LOG_DIR="${LOG_DIR:-$REPO_ROOT/logs}"
mkdir -p "$LOG_DIR" 2>/dev/null || true

# Create the watchdog script that will run inside the daemon
{
  printf '#!/bin/bash\n'
  printf 'cd %q || exit 1\n' "$REPO_ROOT"
  printf 'LOG_FILE=%q\n' "$LOG_DIR/bd-server.log"
  cat << 'EOF'
while true; do
  PORT="${PORT:-3000}" NODE_ENV=production node dist/server.cjs >>"$LOG_FILE" 2>&1
  echo "[$(date)] node exited ($?) — restarting in 1s" >>"$LOG_FILE"
  sleep 1
done
EOF
} > /tmp/bd-watchdog.sh
chmod +x /tmp/bd-watchdog.sh

# Launch with setsid — creates a new session, fully detached
setsid /tmp/bd-watchdog.sh </dev/null >/dev/null 2>&1 &
exit 0
