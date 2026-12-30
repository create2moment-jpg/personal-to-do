#!/usr/bin/env bash
# Try the app with made-up demo data in ~/PersonalProductivityDemo (never your real folder).
# Prefers port 8766 (whatever PPOS_PORT says for your real app); the next free one if it is taken.
#   commands/demo.sh [--port N]
source "$(dirname "$0")/_lib.sh"
export PPOS_PORT=8766
export PPOS_LOCAL_DATA_DIR="$HOME/PersonalProductivityDemo"
# while the demo runs, nothing is built or seeded
if [ -x "$PPOS_BIN" ] && "$PPOS_BIN" status >/dev/null 2>&1; then exec "$(dirname "$0")/serve.sh" "$@"; fi
ensure_python
build_web
"$PPOS_BIN" demo >/dev/null 2>&1 || true
exec "$(dirname "$0")/serve.sh" "$@"
