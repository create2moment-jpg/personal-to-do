#!/usr/bin/env bash
# The speech model for speaking instead of typing: set it up, look at it, remove it.
#   commands/voice.sh install [--from FILE] | status | remove
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
only_options "" "--from" words ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
ensure_python
exec "$PPOS_BIN" voice ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
