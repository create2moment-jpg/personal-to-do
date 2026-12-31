#!/usr/bin/env bash
# The `ppos` shell command (installed by commands/install-shell.sh).
#
#   ppos                  build if needed, upgrade the database if needed, serve, open the browser
#   ppos serve [opts]     the same, with options (--port N, --no-open, --data-dir DIR)
#   ppos update           git pull + dependencies + build + database upgrade
#   ppos refresh          all in one: latest version, stop, build, upgrade, start (--port N changes the port)
#   ppos build            rebuild the web app
#   ppos setup            first-time setup
#   ppos status           is it running, and where
#   ppos stop             stop the running server
#   ppos logs             every request, to scroll through (-f: as they come); serve shows only failed ones
#   ppos debug            the browser shows an old page? says why and what to do (only reads)
#   ppos demo             the app with made-up demo data (port 8766)
#   ppos migrate          show and apply database upgrades
#   ppos voice install    set up speaking instead of typing (also: status, remove)
#   ppos help             this list
#   ppos <anything else>  passed to the ppos program itself: backup, restore, export, import, doctor, token, pair…
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/_lib.sh"
export PPOS_COMMAND=ppos # what messages tell you to type
parse_data_dir "$@" # --data-dir anywhere: exported for every command below
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
cmd="${1:-serve}"
case "$cmd" in
  --version|-V|-h|--help) ;;        # not options for serve
  -*) cmd=serve; set -- serve "$@" ;; # "ppos --port 9000" = serve with options
esac
[ $# -gt 0 ] && shift
case "$cmd" in
  serve|start)   exec "$here/serve.sh" "$@" ;;
  update)        exec "$here/update.sh" "$@" ;;
  refresh)       exec "$here/refresh.sh" "$@" ;;
  build)         exec "$here/build.sh" "$@" ;;
  setup)         exec "$here/setup.sh" "$@" ;;
  stop)          exec "$here/stop.sh" "$@" ;;
  debug)         exec "$here/debug/page.sh" "$@" ;;
  demo)          exec "$here/demo.sh" ${PPOS_GIVEN_DIR:+--data-dir "$PPOS_GIVEN_DIR"} "$@" ;;
  migrate)       if [ $# -eq 0 ]; then exec "$here/migrate.sh"; fi ;;
  help|-h|--help)
    usage
    if [ -x "$PPOS_BIN" ]; then
      echo; echo "Program commands (ppos <command> --help for details):"
      exec "$PPOS_BIN" --help
    fi
    exit 0 ;;
esac
# everything else goes to the program itself (the data folder travels in PPOS_LOCAL_DATA_DIR)
for a in "$@"; do # asking for help never installs anything
  case "$a" in -h|--help)
    if [ -x "$PPOS_BIN" ]; then exec "$PPOS_BIN" "$cmd" "$@"; fi
    usage; exit 0 ;;
  esac
done
ensure_python
exec "$PPOS_BIN" "$cmd" "$@"
