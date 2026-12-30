#!/usr/bin/env bash
# Try the app with made-up demo data in ~/PersonalProductivityDemo (never your real folder).
# Prefers port 8766 (whatever PPOS_PORT says for your real app); the next free one if it is taken.
#   commands/demo.sh [--port N] [--no-open] [--data-dir EMPTY_OR_DEMO_FOLDER]
source "$(dirname "$0")/_lib.sh"
export PPOS_PORT=8766
parse_data_dir "$@"
only_options "--open --no-open" "--port --host" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
export PPOS_LOCAL_DATA_DIR="${PPOS_GIVEN_DIR:-$HOME/PersonalProductivityDemo}"
# while the demo runs, nothing is built or seeded
if [ -x "$PPOS_BIN" ] && "$PPOS_BIN" status >/dev/null 2>&1; then exec "$(dirname "$0")/serve.sh" "$@"; fi
ensure_python
"$PPOS_BIN" ${PPOS_GIVEN_DIR:+--data-dir "$PPOS_GIVEN_DIR"} demo >/dev/null || die "the demo was not started"
build_web
exec "$(dirname "$0")/serve.sh" "$@"
