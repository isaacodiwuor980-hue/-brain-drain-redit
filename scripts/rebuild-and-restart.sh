#!/bin/bash
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1
LOG_DIR="${LOG_DIR:-$REPO_ROOT/logs}"
mkdir -p "$LOG_DIR" 2>/dev/null || true

# REBUILD + RESTART: Use this after making code changes.
# 1. Kill the production server
# 2. Rebuild the production bundle
# 3. Start the production server fresh

# Kill existing server
for d in /proc/[0-9]*; do
  if [ -r "$d/cmdline" ]; then
    cmd=$(tr '\0' ' ' < "$d/cmdline" 2>/dev/null)
    if echo "$cmd" | grep -qE "dist/server|tsx.*server"; then
      kill -9 $(basename $d) 2>/dev/null
    fi
  fi
done

sleep 2

# Rebuild
echo "Building..."
npm run build

# Start production server
PORT="${PORT:-3000}" NODE_ENV=production node dist/server.cjs < /dev/null > "$LOG_DIR/dev.log" 2>&1 &
