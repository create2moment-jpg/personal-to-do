#!/usr/bin/env bash
# Shared helpers for the scripts in commands/. Sourced, not run.
#
# Every command works from any directory and only touches this checkout
# (.venv, apps/web/node_modules, apps/web/dist) and your data folder.
# Data folder: --data-dir DIR, else $PPOS_LOCAL_DATA_DIR, else ~/PersonalProductivityData.

set -euo pipefail

PPOS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PPOS_BIN="$PPOS_ROOT/.venv/bin/ppos"
PPOS_PY="$PPOS_ROOT/.venv/bin/python"
PPOS_WEB="$PPOS_ROOT/apps/web"

say()  { printf '\033[1;34m›\033[0m %s\n' "$*" >&2; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }

# The comment at the top of the script that runs.
usage() { sed -n '2,/^[^#]/{/^#/p;}' "$0" | sed 's/^# \{0,1\}//'; }

# Before a script does anything: "-h"/"--help" shows its usage, and what it does not know stops it
# with exit 2. $1: options without a value, $2: options with one, $3: "words" when it takes
# arguments besides them, else "". The script's arguments follow.
only_options() {
  local flags=" $1 " valued=" $2 " words="$3" a
  shift 3
  for a in "$@"; do case "$a" in -h|--help) usage; exit 0 ;; esac; done
  while [ $# -gt 0 ]; do
    a="$1"; shift
    case "$a" in
      --*=*) case "$valued" in *" ${a%%=*} "*) continue ;; esac ;;
      -*)
        case "$flags" in *" $a "*) continue ;; esac
        case "$valued" in
          *" $a "*)
            [ $# -gt 0 ] || { printf '%s needs a value\n' "$a" >&2; exit 2; }
            shift; continue ;;
        esac ;;
      *) [ -z "$words" ] || continue ;;
    esac
    printf 'unknown option: %s (see --help)\n' "$a" >&2
    exit 2
  done
}

# Pull "--data-dir DIR" / "--data-dir=DIR" out of the arguments into PPOS_LOCAL_DATA_DIR.
# The remaining arguments are left in PPOS_ARGS.
parse_data_dir() {
  PPOS_ARGS=()
  PPOS_GIVEN_DIR="" # the folder, when --data-dir named it (not the environment)
  while [ $# -gt 0 ]; do
    case "$1" in
      --data-dir) [ $# -ge 2 ] || die "--data-dir needs a folder"; PPOS_GIVEN_DIR="$2"; export PPOS_LOCAL_DATA_DIR="$2"; shift 2 ;;
      --data-dir=*) PPOS_GIVEN_DIR="${1#--data-dir=}"; export PPOS_LOCAL_DATA_DIR="$PPOS_GIVEN_DIR"; shift ;;
      *) PPOS_ARGS+=("$1"); shift ;;
    esac
  done
  if [ -n "${PPOS_LOCAL_DATA_DIR:-}" ]; then
    case "$PPOS_LOCAL_DATA_DIR" in "~"*) PPOS_LOCAL_DATA_DIR="$HOME${PPOS_LOCAL_DATA_DIR#\~}" ;; esac
    export PPOS_LOCAL_DATA_DIR
  fi
}

pick_python() {
  for candidate in python3.13 python3.12 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
      echo "$candidate"; return 0
    fi
  done
  die "Python 3.10 or newer is required (https://www.python.org/downloads/)"
}

# true when $1 is missing or any of the following paths holds a file newer than it
stale() {
  local target="$1"; shift
  [ -e "$target" ] || return 0
  local p
  for p in "$@"; do
    [ -e "$p" ] || continue
    if [ -n "$(find "$p" -newer "$target" -type f -not -path '*/node_modules/*' 2>/dev/null | head -n 1)" ]; then
      return 0
    fi
  done
  return 1
}

# Python environment: create .venv and install the locked dependencies when missing or changed.
ensure_python() {
  local stamp="$PPOS_ROOT/.venv/.ppos-deps-stamp"
  if [ ! -x "$PPOS_PY" ]; then
    say "creating the Python environment (.venv)"
    "$(pick_python)" -m venv "$PPOS_ROOT/.venv"
  fi
  if stale "$stamp" "$PPOS_ROOT/requirements-dev.lock" "$PPOS_ROOT/pyproject.toml" || [ ! -x "$PPOS_BIN" ]; then
    say "installing Python dependencies"
    local log="$PPOS_ROOT/.venv/ppos-install.log"
    if ! { "$PPOS_PY" -m pip install --upgrade pip &&
           "$PPOS_PY" -m pip install --require-hashes -r "$PPOS_ROOT/requirements-dev.lock" &&
           "$PPOS_PY" -m pip install --no-deps -e "$PPOS_ROOT"; } >"$log" 2>&1; then
      tail -n 30 "$log" >&2
      die "installing Python dependencies failed (full log: $log)"
    fi
    touch "$stamp"
    ok "Python dependencies installed"
  fi
}

# Web dependencies: npm ci when node_modules is missing or the lock file changed.
ensure_node_modules() {
  command -v npm >/dev/null 2>&1 || die "Node.js (npm) is needed to build the web app: https://nodejs.org"
  if stale "$PPOS_WEB/node_modules/.package-lock.json" "$PPOS_WEB/package-lock.json" "$PPOS_WEB/package.json"; then
    say "installing web dependencies (npm ci)"
    (cd "$PPOS_WEB" && npm ci --no-audit --no-fund --loglevel=error)
    ok "web dependencies installed"
  fi
}

web_is_stale() {
  stale "$PPOS_WEB/dist/index.html" \
    "$PPOS_WEB/src" "$PPOS_WEB/public" "$PPOS_WEB/index.html" \
    "$PPOS_WEB/package.json" "$PPOS_WEB/package-lock.json" "$PPOS_WEB"/vite.config.* "$PPOS_WEB"/tsconfig*.json
}

# Build the web app. "force" rebuilds even when it looks up to date.
build_web() {
  if [ "${1:-}" = "force" ] || web_is_stale; then
    ensure_node_modules
    say "building the web app"
    local log="${TMPDIR:-/tmp}/ppos-web-build.log"
    if ! (cd "$PPOS_WEB" && npm run build) >"$log" 2>&1; then
      tail -n 30 "$log" >&2
      die "web build failed (full log: $log)"
    fi
    rm -f "$log"
    ok "web app built"
  fi
}

# Build the web app into apps/web/dist.next, leaving the served build (dist) untouched: an update
# swaps the two only after the server has stopped.
build_web_next() {
  ensure_node_modules
  say "building the web app"
  rm -rf "$PPOS_WEB/dist.next"
  (cd "$PPOS_WEB" && npm run build -- --outDir dist.next)
  [ -f "$PPOS_WEB/dist.next/index.html" ] || die "the web build made nothing"
  ok "web app built"
}

# Apply pending database migrations. `ppos migrate up` writes a backup first.
migrate_if_needed() {
  local status
  status="$("$PPOS_BIN" migrate status 2>&1)" || true
  if printf '%s\n' "$status" | grep -q ': pending'; then
    local n
    n="$(printf '%s\n' "$status" | grep -c ': pending')"
    if [ "${PPOS_NO_AUTO_MIGRATE:-0}" = "1" ]; then
      die "$n pending migration(s). Run: $PPOS_ROOT/commands/migrate.sh"
    fi
    say "upgrading the database ($n migration(s)); a backup is written first"
    "$PPOS_BIN" migrate up
    ok "database upgraded"
  fi
}

# Files of yours (untracked or ignored) where the new version ($1) would write: git would replace an
# ignored one without a word.
in_the_way() {
  git diff --no-renames --name-only --diff-filter=A -z HEAD "$1" | while IFS= read -r -d '' path; do
    part="" rest="$path"
    while :; do
      part="${part:+$part/}${rest%%/*}"
      if [ -e "$part" ] || [ -L "$part" ]; then
        if [ -d "$part" ] && [ ! -L "$part" ]; then
          if [ "$part" = "$path" ] && [ -n "$(git ls-files --others -- "$part")" ]; then printf '  %s\n' "$part"; break; fi
        elif [ "$part" = "$path" ] || ! git ls-files --error-unmatch -- "$part" >/dev/null 2>&1; then
          printf '  %s\n' "$part"; break
        fi
      else
        break
      fi
      case "$rest" in */*) rest="${rest#*/}" ;; *) break ;; esac
    done
  done
}

# An update from Settings that was cut off while it put the previous version back: finish it, or say what to do.
finish_cut_off() {
  [ -x "$PPOS_PY" ] || return 0
  "$PPOS_PY" -m ppos.infrastructure.updater "$PPOS_ROOT" || true
}

# The newest published version, for "ppos update" and "ppos refresh": only origin's main, the folder's git hooks off,
# and never over a file of yours. Fails, saying why, without changing anything.
get_latest() {
  finish_cut_off
  local changed branch new blocked quiet="core.hooksPath=/dev/null"
  changed="$(git status --porcelain --untracked-files=no)" || return 1
  if [ -n "$changed" ]; then
    printf '%s\n' "$changed" >&2
    warn "these files were changed in this folder; commit or stash them first (git status). Nothing was changed"
    return 1
  fi
  branch="$(git rev-parse --abbrev-ref HEAD)" || return 1
  if [ "$branch" != main ]; then
    warn "this folder is on '$branch', not on main, and only main is updated. Nothing was fetched or changed (git checkout main)"
    return 1
  fi
  say "getting the latest version"
  git -c "$quiet" fetch --quiet origin +refs/heads/main:refs/remotes/origin/main || { warn "the latest version could not be fetched"; return 1; }
  new="$(git rev-parse --verify refs/remotes/origin/main)" || return 1
  blocked="$(in_the_way "$new")" || return 1
  if [ -n "$blocked" ]; then
    printf '%s\n' "$blocked" >&2
    warn "the new version brings files where you have your own (listed above); nothing was changed. Move or rename them, then run this again"
    return 1
  fi
  git -c "$quiet" merge --ff-only --no-overwrite-ignore --quiet "$new"
}
