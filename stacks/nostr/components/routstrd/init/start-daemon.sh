#!/bin/sh
set -eu

# Env:
#   ROUTSTRD_HOST  listen address passed to routstrd daemon
#   ROUTSTRD_PORT  listen port passed to routstrd daemon

# Runtime deps for the Bun binary; packages installed by the init container
# do not carry over to this container's rootfs.
apk add --no-cache libstdc++ ca-certificates >/dev/null
exec /data/bin/routstrd daemon --host "$ROUTSTRD_HOST" --port "$ROUTSTRD_PORT"
