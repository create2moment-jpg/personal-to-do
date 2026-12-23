#!/usr/bin/env bash
# Get the latest version and make it ready: git pull, dependencies, build, database upgrade.
#   commands/update.sh [--data-dir DIR]
#
# --step deps|python|build|migrate does one part only: Settings > About > Update runs deps and build in
# a second folder holding the new version (the build goes to apps/web/dist.next), and python and
# migrate here after the server stopped.
source "$(dirname "$0")/_lib.sh"

# Files of yours (untracked or ignored) where the new version ($1) would write: git would replace an
# ignored one without a word.
in_the_way() {
  git diff --no-renames --name-only --diff-filter=A -z HEAD "$1" | while IFS= read -r -d '' path; do
    part="" rest="$path"
    while :; do
      part="${part:+$part/}${rest%%/*}"
      if [ -e "$part" ] || [ -L "$part" ]; then
        if [ -d "$part" ] && [ ! -L "$part" ]; then
          if [ "$part" = "$path" ] && [ -n "$(git ls-files --others -- "$part")" ]; then printf '  %s\n' "$part"; break; fi
        elif [ "$part" = "$path" ] || ! git ls-files --error-unmatch -- "$part" >/dev/null 2>&1; then
          printf '  %s\n' "$part"; break
        fi
      else
        break
      fi
      case "$rest" in */*) rest="${rest#*/}" ;; *) break ;; esac
    done
  done
}

get_latest() {
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    die "this checkout has local changes; commit or stash them first (git status)"
  fi
  say "pulling the latest version"
  git fetch --quiet
  local new blocked
  new="$(git rev-parse --verify '@{u}')" || die "this branch has no upstream to pull from"
  blocked="$(in_the_way "$new")"
  if [ -n "$blocked" ]; then
    printf '%s\n' "$blocked" >&2
    die "the new version brings files where you have your own (listed above); nothing was changed. Move or rename them, then run this again"
  fi
  git merge --ff-only --no-overwrite-ignore "$new"
}

# All in one function: bash has read it to the end before git replaces this file.
main() {
  local step=all
  parse_data_dir "$@"
  set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
  if [ "${1:-}" = "--step" ]; then step="${2:?--step needs a name}"; fi
  cd "$PPOS_ROOT"
  case "$step" in
    python) ensure_python ;;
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
