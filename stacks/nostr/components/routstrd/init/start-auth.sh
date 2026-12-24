#!/bin/sh
set -eu

# Env:
#   ROUTSTRD_DIR              shared data dir (/data)
#   ROUTSTRD_AUTH_ADMIN_NPUBS operator admin npubs from auth/allowedAdmins
#   ROUTSTRD_AUTH_*           auth proxy host/port/upstream/public URL

# The daemon's own npub is always an admin so the pod CLI stays usable.
npub=$(/usr/local/bin/routstrd npubs whoami 2>/dev/null | sed -n 's/^Your npub: //p' || true)
if [ -n "$npub" ]; then
    export ROUTSTRD_AUTH_ADMIN_NPUBS="${npub}${ROUTSTRD_AUTH_ADMIN_NPUBS:+,${ROUTSTRD_AUTH_ADMIN_NPUBS}}"
fi

exec /usr/local/bin/bun run /app/code/src/index.ts start
