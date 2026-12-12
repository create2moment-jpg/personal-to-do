#!/usr/bin/env bash
# Try the app with made-up demo data in ~/PersonalProductivityDemo (never your real folder).
# Runs on port 8766 so it never collides with your real app on 8765.
#   commands/demo.sh [--port N]
export PPOS_PORT="${PPOS_PORT:-8766}"
source "$(dirname "$0")/_lib.sh"
export PPOS_LOCAL_DATA_DIR="$HOME/PersonalProductivityDemo"
ensure_python
build_web
"$PPOS_BIN" demo >/dev/null 2>&1 || true
exec "$(dirname "$0")/serve.sh" "$@"
