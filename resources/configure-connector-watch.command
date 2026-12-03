#!/bin/sh
set -eu

resources_dir=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
script=configure-connector-watch.cjs
if [ "${1:-}" = "--composio" ]; then
  script=configure-composio-watch.cjs
  shift
fi
exec env ELECTRON_RUN_AS_NODE=1 "$resources_dir/../MacOS/Shoggoth" "$resources_dir/app.asar/scripts/$script" "$@"
