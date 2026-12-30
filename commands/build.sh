#!/usr/bin/env bash
# Install what is missing and rebuild the web app (always rebuilds).
#   commands/build.sh
source "$(dirname "$0")/_lib.sh"
only_options "" "" "" "$@"
ensure_python
build_web force
