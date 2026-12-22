#!/usr/bin/env bash
# Start Personal OS. Sets up and builds whatever is missing or out of date first:
#   Python environment → web dependencies → web build → database upgrade → serve.
#
#   commands/serve.sh [--data-dir DIR] [--port N] [--no-open] [--host HOST]
#
# Already running on the port? It just opens the browser.
# Set PPOS_NO_AUTO_MIGRATE=1 to stop instead of upgrading the database.
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}

# honour --port for the "already running" check
prev=""
for a in "$@"; do
  case "$a" in --port=*) PPOS_PORT="${a#--port=}" ;; esac
  [ "$prev" = "--port" ] && PPOS_PORT="$a"
  prev="$a"
done

if ppos_service_active && ! server_running; then
  say "the background service is starting; waiting for it"
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    server_running && break
    sleep 1
  done
fi

if server_running; then
  ok "Personal OS is already running on port $PPOS_PORT"
  open_browser
  exit 0
fi

ensure_python
build_web
migrate_if_needed
say "starting Personal OS on http://127.0.0.1:$PPOS_PORT (Ctrl+C stops it)"
has_port=0; for a in "$@"; do case "$a" in --port|--port=*) has_port=1 ;; esac; done
if [ "$has_port" = 1 ]; then exec "$PPOS_BIN" serve "$@"; else exec "$PPOS_BIN" serve --port "$PPOS_PORT" "$@"; fi
