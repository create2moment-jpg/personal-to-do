#!/usr/bin/env bash
# Write a verified backup of your data folder.
#   commands/backup.sh [--data-dir DIR]
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
ensure_python
exec "$PPOS_BIN" backup ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
