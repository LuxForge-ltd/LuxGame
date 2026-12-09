#!/bin/sh
# Starts the LuxGame API. The statistics spool lives on the service's volume (LUXGAME_STATS_SPOOL_DIR).
# LuxRail volumes are owned by root: when the service runs as root (Run as user 0), give the spool
# to the luxgame account and drop to it, so the API itself never runs as root.
set -eu
start_api() {
    exec "$@" python -m uvicorn backend.main:app --host 0.0.0.0 --port "$PORT" --timeout-graceful-shutdown 3
}
if [ "$(id -u)" = "0" ]; then
    mkdir -p "$LUXGAME_STATS_SPOOL_DIR"
    chown -R luxgame:luxgame "$LUXGAME_STATS_SPOOL_DIR"
    start_api setpriv --reuid=luxgame --regid=luxgame --init-groups
fi
start_api
