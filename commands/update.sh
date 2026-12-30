#!/usr/bin/env bash
# Get the latest version and make it ready: git pull, dependencies, build, database upgrade.
#   commands/update.sh [--data-dir DIR]
#
# --step deps|python|build|migrate does one part only: Settings > About > Update runs deps and build in
# a second folder holding the new version (the build goes to apps/web/dist.next), and python and
# migrate here after the server stopped.
source "$(dirname "$0")/_lib.sh"

# All in one function: bash has read it to the end before git replaces this file.
main() {
  local step=all
  parse_data_dir "$@"
  set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
  only_options "" "--step" "" "$@"
  if [ "${1:-}" = "--step" ]; then step="${2:?--step needs a name}"; fi
  cd "$PPOS_ROOT"
  case "$step" in
    python) ensure_python ;;
    deps) ensure_python; ensure_node_modules ;;
    build) build_web_next ;;
    migrate) migrate_if_needed ;;
    all)
      get_latest || die "not updated"
      ensure_python
      build_web
      migrate_if_needed
      ok "up to date ($(git log -1 --format='%h %s'))" ;;
    *) die "unknown step: $step" ;;
  esac
}
main "$@"
exit
