#!/usr/bin/env bash
# First-time setup: Python environment, web dependencies, git hooks, web build.
#   commands/setup.sh
source "$(dirname "$0")/_lib.sh"
only_options "" "" "" "$@"
ensure_python
ensure_node_modules
[ -d "$PPOS_ROOT/.git" ] && bash "$PPOS_ROOT/scripts/install-git-hooks.sh" >/dev/null 2>&1 || true
build_web
ok "set up. Start it with: $PPOS_ROOT/commands/serve.sh"
