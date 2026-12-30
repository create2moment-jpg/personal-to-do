#!/usr/bin/env bash
# Import data converted to the ppos-import format (see docs/importing.md).
# Dry run by default; add --apply to write (a backup is taken first).
#   commands/import.sh FILE... [--apply] [--data-dir DIR]
#   commands/import.sh --schema | --example
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "--apply --schema --example" "" words ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
ensure_python
exec "$PPOS_BIN" import ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
