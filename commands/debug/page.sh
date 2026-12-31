#!/usr/bin/env bash
# Why does the browser show an old page? Looks at the running app, the app folder and the built page,
# and says what to do. It only reads.
#   commands/debug/page.sh     (or: ppos debug)
source "$(dirname "$0")/../_lib.sh"
parse_data_dir "$@"
only_options "" "" "" ${PPOS_ARGS[@]+"${PPOS_ARGS[@]}"}
[ -x "$PPOS_PY" ] || die "nothing is installed in $PPOS_ROOT yet: run ppos"

data="${PPOS_LOCAL_DATA_DIR:-$HOME/PersonalProductivityData}"
line() { printf '  %-22s %s\n' "$1" "$2"; }
# one value of the note the running app leaves in the data folder
noted() { "$PPOS_PY" -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2]) or "")' "$data/config/server.json" "$1" 2>/dev/null || true; }
# a page of the running app, never through a proxy
get() { "$PPOS_PY" -c 'import sys,urllib.request as u; sys.stdout.buffer.write(u.build_opener(u.ProxyHandler({})).open(sys.argv[1], timeout=5).read())' "$1" 2>/dev/null || true; }
script_of() { grep -o 'assets/index-[^"]*\.js' | head -n 1 || true; }
version_of() { sed -nE 's/^__version__ = "(.*)"/\1/p' "$1/packages/ppos/__init__.py" 2>/dev/null || true; }
built() { date -r "$1/apps/web/dist/index.html" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "never"; }

exec 2>&1
echo "Personal OS page check"
line "app folder" "$PPOS_ROOT"
line "its version" "$(version_of "$PPOS_ROOT") ($(git -C "$PPOS_ROOT" log -1 --format='%h, %cd' --date=format:'%Y-%m-%d %H:%M' 2>/dev/null || echo 'no git'))"
line "its page was built" "$(built "$PPOS_ROOT")"
if ! "$PPOS_BIN" status >/dev/null 2>&1; then
  line "running" "no (data folder $data)"
  echo; warn "Personal OS is not running with this data folder. Start it: ppos"
  exit 1
fi
port="$(noted port)"
address="http://127.0.0.1:$port/"
from="$(noted checkout)"
line "running" "$address  version $(noted version) ($(noted build))"
line "started from" "${from:-unknown}"
served="$(get "$address" | script_of)"
disk="$(script_of < "$PPOS_ROOT/apps/web/dist/index.html" 2>/dev/null || true)"
line "page it sends" "${served:-none}"
line "page in the folder" "${disk:-none}"
new=no
if [ "$served" = "$disk" ] && [ -n "$disk" ]; then code="$(cat "$PPOS_ROOT/apps/web/dist/$disk")"; else code="$(get "$address$served")"; fi # asked only when it must be: each request is in the log read below
case "$code" in *workspace-version*) new=yes ;; esac
line "version beside name" "$new"
asked="$(grep -oE '^[^ ]+ [0-9:]+|assets/index-[^" ]*\.js' "$data/cache/log/requests.log" 2>/dev/null | grep -B1 'assets/index-' | tail -n 2 | paste -sd' ' - || true)"
line "last page a browser got" "${asked:-none since the start (it used one it had stored)}"

echo
if [ -n "$from" ] && [ "$(cd "$from" 2>/dev/null && pwd -P)" != "$(cd "$PPOS_ROOT" && pwd -P)" ]; then
  warn "There are two copies of the app. The running one is in $from, but this command belongs to $PPOS_ROOT."
  echo "  Do this:  $PPOS_ROOT/commands/refresh.sh"
elif [ -n "$served" ] && [ "$served" != "$disk" ]; then
  warn "The app sends a page from another place than its folder. Is PPOS_WEB_DIST_DIR set?"
  echo "  Send a photo of this."
elif [ -z "$served" ] || web_is_stale; then
  warn "The built page is older than the app."
  echo "  Do this:  ppos build"
elif [ "$new" = no ]; then
  warn "The built page is old although it looks fresh."
  echo "  Send a photo of this."
else
  ok "The app sends the new page. The browser shows one it had stored, or another address."
  echo "  1. Close every Personal OS tab."
  echo "  2. Run:  ppos pair     and open the link it prints. It must begin with $address"
  echo "  Still old? Open a new link from ppos pair in a private window, and send a photo of both."
fi
