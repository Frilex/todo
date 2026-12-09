#!/bin/sh
set -e
# Started as root (default): make sure the data folder belongs to the app user,
# also for bind mounts like /volume1/docker/todo, then drop root rights.
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "${DATA_DIR:-/data}"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
