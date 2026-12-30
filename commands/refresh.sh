#!/usr/bin/env bash
# One command for everything: repair the `ppos` shell command, get the latest version,
# stop the running Personal OS, build, upgrade the database, start again, open the browser.
#
#   commands/refresh.sh              keeps the port you use (9876 the first time)
#   commands/refresh.sh --port 9988  uses this port from now on
#
# Another program on the port is never touched: the app runs on the next free one while it is there.
# --rc FILE and --no-shell (leave the shell file alone) are for unusual set-ups.
source "$(dirname "$0")/_lib.sh"

# All in one function: bash has read it to the end before git replaces this file.
main() {
  local port="" rc="" shell=1
  parse_data_dir "$@"
  set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
  only_options "--no-shell --open --no-open" "--port --rc --host" "" "$@"
  while [ $# -gt 0 ]; do
    case "$1" in
      --port) port="${2:?--port needs a number}"; shift 2 ;;
      --port=*) port="${1#--port=}"; shift ;;
      --rc) rc="${2:?--rc needs a file}"; shift 2 ;;
      --no-shell) shell=0; shift ;;
      *) break ;; # the rest goes to serve (--no-open, --host …)
    esac
  done
  cd "$PPOS_ROOT"

  # 1. the newest version first: when this fails, the running app is left alone
  get_latest || die "not updated. Nothing was stopped or deleted."

  # 2. the preferred port: the one asked for, else the one so far, else 9876 (8765 is often taken)
  if [ -z "$port" ]; then
    port="$("$PPOS_ROOT/commands/install-shell.sh" --show-port ${rc:+--rc "$rc"})"
    port="${port:-9876}"
  fi
  case "$port" in *[!0-9]*|"") die "not a port number: $port" ;; esac
  say "stopping Personal OS, if it runs"
  ensure_python
  "$PPOS_BIN" stop || die "the running Personal OS could not be stopped, so nothing was built or started"
  export PPOS_PORT="$port"

  # 3. the `ppos` command: ours comes last and wins over an older one
  if [ "$shell" = 1 ]; then
    "$PPOS_ROOT/commands/install-shell.sh" --port "$port" ${rc:+--rc "$rc"} \
      ${PPOS_LOCAL_DATA_DIR:+--data-dir "$PPOS_LOCAL_DATA_DIR"}
  fi

  # 4. dependencies, build, database upgrade (with a backup), start
  ok "version: $(git log -1 --format='%h, %cd' --date=format:'%Y-%m-%d %H:%M')"
  exec "$PPOS_ROOT/commands/serve.sh" --port "$port" "$@"
}
main "$@"
exit
