#!/usr/bin/env bash
# One command for everything: repair the `ppos` shell command, get the latest version,
# stop the running Personal OS, build, upgrade the database, start again, open the browser.
#
#   commands/refresh.sh              keeps the port you use (9876 the first time)
#   commands/refresh.sh --port 9988  uses this port from now on
#
# Another program on the port is never touched: the next free port is taken instead.
# --rc FILE and --no-shell (leave the shell file alone) are for unusual set-ups.
source "$(dirname "$0")/_lib.sh"

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Stop Personal OS on a port (never another program) and wait until it has gone.
stop_ours() {
  port_busy "$1" || return 0
  "$PPOS_ROOT/commands/stop.sh" --port "$1" || return 0
  local i
  for i in $(seq 1 50); do port_busy "$1" || return 0; sleep 0.2; done
}

# All in one function: bash has read it to the end before git replaces this file.
main() {
  local port="" rc="" shell=1
  parse_data_dir "$@"
  set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
  while [ $# -gt 0 ]; do
    case "$1" in
      --port) port="${2:?--port needs a number}"; shift 2 ;;
      --port=*) port="${1#--port=}"; shift ;;
      --rc) rc="${2:?--rc needs a file}"; shift 2 ;;
      --no-shell) shell=0; shift ;;
      -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) break ;; # the rest goes to serve (--no-open, --host …)
    esac
  done
  cd "$PPOS_ROOT"

  # 1. the newest version first: when this fails, the running app is left alone
  local changed; changed="$(git status --porcelain --untracked-files=no)"
  if [ -n "$changed" ]; then
    printf '%s\n' "$changed" >&2
    die "not updated: these files were changed in this folder. Nothing was stopped or deleted."
  fi
  say "getting the latest version"
  git pull --ff-only || die "the latest version could not be fetched. Nothing was stopped."

  # 2. the port: the one asked for, else the one in use so far, else 9876 (8765 is often taken)
  if [ -z "$port" ]; then
    port="$("$PPOS_ROOT/commands/install-shell.sh" --show-port ${rc:+--rc "$rc"})"
    port="${port:-9876}"
  fi
  case "$port" in *[!0-9]*|"") die "not a port number: $port" ;; esac
  say "stopping Personal OS, if it runs"
  local p
  for p in $(printf '%s\n' "$port" "$PPOS_PORT" 8765 | sort -un); do stop_ours "$p"; done
  local first="$port"
  while port_busy "$port"; do
    port=$((port + 1))
    [ "$port" -le $((first + 50)) ] || die "no free port from $first on"
  done
  [ "$port" = "$first" ] || warn "port $first is used by another program: Personal OS now uses $port"
  export PPOS_PORT="$port"

  # 3. the `ppos` command: ours comes last and wins over an older one
  if [ "$shell" = 1 ]; then
    "$PPOS_ROOT/commands/install-shell.sh" --port "$port" ${rc:+--rc "$rc"} \
      ${PPOS_LOCAL_DATA_DIR:+--data-dir "$PPOS_LOCAL_DATA_DIR"}
  fi

  # 4. dependencies, build, database upgrade (with a backup), start
  ok "version: $(git log -1 --format='%h, %cd' --date=format:'%Y-%m-%d %H:%M')"
  exec "$PPOS_ROOT/commands/serve.sh" "$@"
}
main "$@"
exit
