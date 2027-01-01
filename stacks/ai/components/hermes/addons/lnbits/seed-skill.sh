#!/bin/sh
set -eu

# Env:
#   ADDON_PATH  read-only addon files (SKILL.md and this script)
#   DATA_PATH   writable profile volume
#   USER_ID     uid/gid that owns the seeded skill

seed_skill() {
    base=$1
    target="$base/skills/lnbits-wallet"
    mkdir -p "$target"
    cp "$ADDON_PATH/SKILL.md" "$target/SKILL.md"
    chown "$USER_ID:$USER_ID" "$base/skills" "$target" "$target/SKILL.md"
}

# Addons apply only to the launch profile.
seed_skill "$DATA_PATH"
