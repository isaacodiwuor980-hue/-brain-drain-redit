#!/bin/bash
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT" || exit 1
LOG_DIR="${LOG_DIR:-$REPO_ROOT/logs}"
mkdir -p "$LOG_DIR" 2>/dev/null || true

# PERMANENT FIX: Run the PRODUCTION server instead of the Vite dev server.
# The production server (dist/server.cjs) serves pre-built static files
# + Express API routes. No Vite, no tsx, no HMR websocket, no on-demand
# compilation — just a plain Node.js HTTP server that is extremely stable.
#
# If code changes are needed later, rebuild with `npm run build` then
# restart this script.

# Ensure the build exists
if [ ! -f dist/server.cjs ]; then
  echo "Building production bundle..."
  npm run build
fi

# Start the production server
PORT="${PORT:-3000}" NODE_ENV=production node dist/server.cjs < /dev/null > "$LOG_DIR/dev.log" 2>&1 &
