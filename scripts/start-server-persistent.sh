#!/bin/bash
# Redirects to the permanent keepalive script.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
bash "$SCRIPT_DIR/keepalive.sh"
