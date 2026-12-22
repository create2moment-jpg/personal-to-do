#!/usr/bin/env bash
# Start Personal OS in the background when you log in (opt-in, Linux). No sudo needed.
#
#   commands/autostart.sh enable [--port N] [--data-dir DIR]   turn it on (and start it now)
#   commands/autostart.sh disable                              turn it off (and stop the background copy)
#   commands/autostart.sh status                               on or off, running or not, which data folder
#
# It uses a systemd user service; without a systemd user session, a desktop autostart entry.
# The service uses the data folder and port you use now, writes a size-limited log to
# ~/.local/state/ppos/ppos.log and upgrades the database (with a backup first) after an update.
# `ppos stop` stops it until your next login (or `ppos`); `ppos update` restarts it on the new version.
source "$(dirname "$0")/_lib.sh"
parse_data_dir "$@"
set -- ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
case "${1:-status}" in enable | disable | status) ;; *) die "usage: autostart.sh enable | disable | status" ;; esac
ensure_python
exec "$PPOS_BIN" autostart "$@"
