#!/usr/bin/env bash
# Show and apply pending database upgrades (a backup is written first).
#   commands/migrate.sh [--data-dir DIR]
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "" "" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
ensure_python
"$PPOS_BIN" migrate status
migrate_if_needed
