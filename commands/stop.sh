#!/usr/bin/env bash
# Stop the Personal OS server listening on the port (default 8765).
#   commands/stop.sh [--port N]
source "$(dirname "$0")/_lib.sh"
[ "${1:-}" = "--port" ] && PPOS_PORT="${2:?--port needs a number}"
if ppos_service_active; then
  # stopped through systemd, so it is not restarted at once; it starts again at your next login or with `ppos`
  systemctl --user stop ppos.service
  ok "stopped Personal OS (the background service); it starts again at your next login, or with: ppos"
  exit 0
fi
command -v lsof >/dev/null 2>&1 || die "lsof is needed to find the server; stop it with Ctrl+C in its terminal"
pids="$(lsof -nP -iTCP:"$PPOS_PORT" -sTCP:LISTEN -t 2>/dev/null || true)"
[ -n "$pids" ] || { ok "nothing is listening on port $PPOS_PORT"; exit 0; }
for pid in $pids; do
  if ps -p "$pid" -o command= 2>/dev/null | grep -q 'ppos'; then
    kill "$pid" && ok "stopped Personal OS (pid $pid)"
  else
    warn "port $PPOS_PORT is used by another program (pid $pid); left it alone"
  fi
done
