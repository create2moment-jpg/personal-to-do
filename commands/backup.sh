#!/usr/bin/env bash
# Write a verified backup of your data folder.
#   commands/backup.sh [--data-dir DIR] [--label NAME] [--dest DIR] [--encrypt] [--passphrase-file FILE]
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "--encrypt" "--label --dest --passphrase-file" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
ensure_python
exec "$PPOS_BIN" backup ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
