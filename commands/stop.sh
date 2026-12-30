#!/usr/bin/env bash
# Stop the Personal OS server of your data folder, on whatever port it runs.
#   commands/stop.sh [--data-dir DIR]
#   commands/stop.sh --port N            the one listening on port N (needs lsof)
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "" "--port" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
port=""
case "${1:-}" in
  --port) port="${2:?--port needs a number}" ;;
  --port=*) port="${1#--port=}" ;;
esac
if [ -z "$port" ]; then
  [ -x "$PPOS_BIN" ] || ensure_python
  exec "$PPOS_BIN" stop
fi
command -v lsof >/dev/null 2>&1 || die "lsof is needed to find the server on a port; leave --port out, or press Ctrl+C in its terminal"
pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
[ -n "$pids" ] || { ok "nothing is listening on port $port"; exit 0; }
for pid in $pids; do
  if ps -p "$pid" -o command= 2>/dev/null | grep -q 'ppos'; then
    kill "$pid" && ok "stopped Personal OS (pid $pid)"
  else
    warn "port $port is used by another program (pid $pid); left it alone"
  fi
done
