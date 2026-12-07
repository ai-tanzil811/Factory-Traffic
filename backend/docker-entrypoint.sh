#!/bin/sh
set -eu

data_directory="$(dirname "$DATABASE_PATH")"
mkdir -p "$data_directory"
if [ "$data_directory" != "/tmp" ]; then
  chown -R node:node "$data_directory"
fi
exec gosu node:node "$@"
