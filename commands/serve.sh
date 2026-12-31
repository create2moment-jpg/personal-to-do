#!/usr/bin/env bash
# Start Personal OS. Sets up and builds whatever is missing or out of date first:
#   Python environment → web dependencies → web build → serve.
# The program upgrades the database itself as it starts, after a backup.
#
#   commands/serve.sh [--data-dir DIR] [--port N] [--no-open] [--host HOST] [--verbose]
#
# Already running with this data folder? Nothing is built or upgraded: it opens the browser there.
# Another program on the port (--port, else PPOS_PORT, else 8765)? The next free one is taken.
# Set PPOS_NO_AUTO_MIGRATE=1 to stop instead of upgrading the database.
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "--open --no-open --verbose" "--port --host" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}

# the program knows whether it runs, and on which port
if [ -x "$PPOS_BIN" ] && "$PPOS_BIN" status >/dev/null 2>&1; then exec "$PPOS_BIN" serve "$@"; fi

ensure_python
build_web
say "starting Personal OS (Ctrl+C stops it)"
exec "$PPOS_BIN" serve "$@"
