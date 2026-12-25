#!/bin/sh
set -eu

# Env:
#   ADDON_PATH  read-only addon files (SKILL.md and this script)
#   DATA_PATH   writable profile volume
#   PROFILES    comma-separated managed profile names
#   USER_ID     uid/gid that owns the seeded skills

seed_skill() {
    base=$1
    target="$base/skills/lnbits-wallet"
    mkdir -p "$target"
    cp "$ADDON_PATH/SKILL.md" "$target/SKILL.md"
    chown "$USER_ID:$USER_ID" "$base/skills" "$target" "$target/SKILL.md"
}

seed_skill "$DATA_PATH"
if [ -n "${PROFILES:-}" ]; then
    printf '%s' "$PROFILES" | tr ',' '\n' | while IFS= read -r name; do
        [ -n "$name" ] || continue
        seed_skill "$DATA_PATH/profiles/$name"
    done
fi
