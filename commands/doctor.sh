#!/usr/bin/env bash
# Check the installation and the data folder, and say what to fix.
#   commands/doctor.sh [--data-dir DIR] [--report [--out PATH]]
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "--report" "--out" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
ensure_python
exec "$PPOS_BIN" doctor ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
