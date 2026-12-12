#!/usr/bin/env bash
# Add a `ppos` command to your shell (zsh or bash). Safe to run again: it replaces its own block.
#
#   commands/install-shell.sh [--data-dir DIR] [--rc FILE]
#
# --data-dir  your data folder (default: ~/PersonalProductivityData)
# --rc        the file to edit (default: ~/.zshrc for zsh, ~/.bashrc for bash)
# Remove it again with: commands/install-shell.sh --remove
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
data_dir=""; rc=""; remove=0
while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir) data_dir="${2:?--data-dir needs a folder}"; shift 2 ;;
    --data-dir=*) data_dir="${1#--data-dir=}"; shift ;;
    --rc) rc="${2:?--rc needs a file}"; shift 2 ;;
    --remove) remove=1; shift ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$rc" ]; then
  case "$(basename "${SHELL:-zsh}")" in
    bash) rc="$HOME/.bashrc" ;;
    *) rc="$HOME/.zshrc" ;;
  esac
fi
case "$data_dir" in "~"*) data_dir="$HOME${data_dir#\~}" ;; esac
begin="# >>> personal-os ppos command >>>"
end="# <<< personal-os ppos command <<<"
touch "$rc"
cp "$rc" "$rc.ppos-backup"
# drop an earlier block of ours
awk -v b="$begin" -v e="$end" '$0==b{skip=1;next} $0==e{skip=0;next} !skip' "$rc.ppos-backup" > "$rc"
if [ "$remove" = 1 ]; then
  echo "✓ removed the ppos command from $rc (previous version saved as $rc.ppos-backup)"
  exit 0
fi
{
  echo "$begin"
  echo "# Added by $here/install-shell.sh — edit there, or run it again."
  echo "unalias ppos 2>/dev/null"
  [ -n "$data_dir" ] && printf 'export PPOS_LOCAL_DATA_DIR=%q\n' "$data_dir"
  # "function name {" is never alias-expanded, so an old alias named ppos cannot break it
  printf 'function ppos { %q "$@"; }\n' "$here/ppos.sh"
  echo "$end"
} >> "$rc"
echo "✓ added the ppos command to $rc (previous version saved as $rc.ppos-backup)"
[ -n "$data_dir" ] && echo "  data folder: $data_dir"
# an older ppos function or alias earlier in the file is overridden, but say so
old="$(grep -nE '^[[:space:]]*(function[[:space:]]+ppos|ppos[[:space:]]*\(\)|alias[[:space:]]+ppos=)' "$rc" | grep -v "$here/ppos.sh" || true)"
if [ -n "$old" ]; then
  echo "! $rc also defines ppos elsewhere (ours comes last and wins, but you may want to delete these lines):"
  echo "$old" | sed 's/^/    line /'
fi
echo "  Open a new terminal (or run: source $rc), then type: ppos"
