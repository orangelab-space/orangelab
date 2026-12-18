#!/bin/sh
set -eu

# Env:
#   ADDON_PATH  this addon's read-only volume carrying forgejo.py
#   DATA_PATH   writable profile volume
#   USER_ID     uid/gid that owns the copied script

# The gateway resolves a route script against $DATA_PATH/scripts and refuses a
# path outside it, so the file is copied rather than read from the addon volume.
mkdir -p "$DATA_PATH/scripts"
cp -f "$ADDON_PATH/forgejo.py" "$DATA_PATH/scripts/forgejo.py"
chmod 755 "$DATA_PATH/scripts/forgejo.py"
chown "$USER_ID:$USER_ID" "$DATA_PATH/scripts/forgejo.py"
