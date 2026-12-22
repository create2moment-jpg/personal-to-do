#!/usr/bin/env bash
# Get the latest version and make it ready: git pull, dependencies, build, database upgrade.
#   commands/update.sh [--data-dir DIR]
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
cd "$PPOS_ROOT"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  die "this checkout has local changes; commit or stash them first (git status)"
fi
say "pulling the latest version"
git pull --ff-only
ensure_python
build_web
if ppos_service_active; then
  # the background copy runs the old code: stop it while the database is upgraded, then start it again
  systemctl --user stop ppos.service
  trap 'systemctl --user start ppos.service >/dev/null 2>&1 || true' EXIT
  restart_note=1
fi
migrate_if_needed
ok "up to date ($(git log -1 --format='%h %s'))"
[ "${restart_note:-0}" = 1 ] && ok "the background service was restarted with the new version"
exit 0
