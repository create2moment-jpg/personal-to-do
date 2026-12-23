#!/usr/bin/env bash
# Get the latest version and make it ready: git pull, dependencies, build, database upgrade.
#   commands/update.sh [--data-dir DIR]
#
# --step get|deps|build|migrate does one part only: Settings > About > Update runs them one at a time
# while the app keeps running (build goes to apps/web/dist.next, swapped in after the server stopped).
source "$(dirname "$0")/_lib.sh"

get_latest() {
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    die "this checkout has local changes; commit or stash them first (git status)"
  fi
  say "pulling the latest version"
  git pull --ff-only
}

# All in one function: bash has read it to the end before git replaces this file.
main() {
  local step=all
  parse_data_dir "$@"
  set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
  if [ "${1:-}" = "--step" ]; then step="${2:?--step needs a name}"; fi
  cd "$PPOS_ROOT"
  case "$step" in
    get) get_latest ;;
    deps) ensure_python; ensure_node_modules ;;
    build) build_web_next ;;
    migrate) migrate_if_needed ;;
    all)
      get_latest
      ensure_python
      build_web
      migrate_if_needed
      ok "up to date ($(git log -1 --format='%h %s'))" ;;
    *) die "unknown step: $step" ;;
  esac
}
main "$@"
exit
