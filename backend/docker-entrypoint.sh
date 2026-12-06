#!/bin/sh
set -eu

data_directory="$(dirname "$DATABASE_PATH")"
mkdir -p "$data_directory"
chown -R node:node "$data_directory"
exec gosu node:node "$@"
