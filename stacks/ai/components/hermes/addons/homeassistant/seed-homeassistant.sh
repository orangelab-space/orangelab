#!/bin/sh
set -eu

# Env:
#   HERMES_BIN       the gateway's own CLI
#   HERMES_HOME      the profile volume being seeded
#   PLATFORM_CONFIG  JSON `platforms.homeassistant` block (enabled/extra)
#   PLUGINS          plugins.enabled, the same list the launch profile loads
#   PROFILES         comma-separated named profiles from hermes:profiles
#   SEED_PATH        read-only config volume holding homeassistant*.env
#   USER_NAME        runtime user the gateway writes its config as
#   USER_ID          uid/gid of that user, for handing files back

failed=0

# This step runs as root, but config.yaml has to stay writable by the runtime
# user. The init container's PATH does not include /command, so a bare
# `s6-setuidgid` lookup fails and every write is skipped — resolve the tool by
# absolute path, and when it is absent write as root and hand the files back.
as_runtime() {
    if [ "$(id -u)" != "0" ]; then
        "$@"
        return $?
    fi
    if [ -x /command/s6-setuidgid ]; then
        /command/s6-setuidgid "$USER_NAME" "$@"
        return $?
    fi
    "$@"
}

set_config() {
    if ! as_runtime "$HERMES_BIN" "$@"; then
        echo "seed-homeassistant: could not set $*" >&2
        failed=1
    fi
}

install_plugin() {
    home=$1
    plugin="$home/plugins/homeassistant"
    if [ -d "$plugin" ]; then
        if [ -f "$plugin/.hermes-catalog.json" ] && [ -f "$plugin/plugin.yaml" ]; then
            return 0
        fi
        # A legacy manually copied plugin has no plugin-manager provenance.
        rm -rf "$plugin"
    fi
    echo "seed-homeassistant: installing homeassistant plugin into $home"
    if ! as_runtime env HERMES_HOME="$home" "$HERMES_BIN" plugins install \
        homeassistant --yes-deps --enable </dev/null; then
        echo "seed-homeassistant: could not install homeassistant plugin into $home" >&2
        failed=1
    fi
}

seed_profile_env() {
    dir=$1
    target="$dir/.env"
    tmp="$target.tmp"
    keys=""
    for src in "$SEED_PATH/homeassistant.env" "$SEED_PATH/homeassistant-token.env"; do
        [ -f "$src" ] || continue
        file_keys=$(cut -d= -f1 "$src" | paste -sd'|' -)
        [ -n "$file_keys" ] || continue
        keys="${keys:+$keys|}$file_keys"
    done
    if [ -f "$target" ] && [ -n "$keys" ]; then
        grep -v -E "^(${keys})=" "$target" > "$tmp" || true
    elif [ -f "$target" ]; then
        cp "$target" "$tmp"
    else
        : > "$tmp"
    fi
    for src in "$SEED_PATH/homeassistant.env" "$SEED_PATH/homeassistant-token.env"; do
        [ -f "$src" ] || continue
        cat "$src" >> "$tmp"
    done
    chmod 600 "$tmp"
    chown "$USER_ID:$USER_ID" "$tmp"
    mv "$tmp" "$target"
}

# Installed through Hermes' plugin manager so upstream updates and provenance
# stay managed; subsequent starts reuse the installed copy.
install_plugin "$HERMES_HOME"
set_config config set --force platforms.homeassistant "$PLATFORM_CONFIG"
set_config config set plugins.enabled \
    "[\"$(printf '%s' "$PLUGINS" | sed 's/,/","/g')\"]"

# A named profile loads plugins from its own directory and reads its own .env
# under multiplexing, so each declared profile gets the plugin and the HASS_*
# keys. Only the launch profile runs the event adapter; a secondary profile with
# HASS_TOKEN would otherwise auto-enable its own adapter and duplicate events.
if [ -n "${PROFILES:-}" ]; then
    for name in $(printf '%s' "$PROFILES" | tr ',' ' '); do
        dir="$HERMES_HOME/profiles/$name"
        if [ ! -d "$dir" ]; then
            echo "seed-homeassistant: profile '$name' is missing" >&2
            failed=1
            continue
        fi
        install_plugin "$dir"
        set_config -p "$name" config set --force platforms.homeassistant \
            '{"enabled":false}'
        set_config -p "$name" config set plugins.enabled \
            "[\"$(printf '%s' "$PLUGINS" | sed 's/,/","/g')\"]"
        seed_profile_env "$dir"
    done
fi

# The root fallback above writes config as root, so backups and configs may be
# root-owned; hand them back to the runtime user.
if [ -n "${USER_ID:-}" ]; then
    if [ -f "$HERMES_HOME/config.yaml" ]; then
        chown "$USER_ID:$USER_ID" "$HERMES_HOME/config.yaml"
    fi
    if [ -d "$HERMES_HOME/backups" ]; then
        chown -R "$USER_ID:$USER_ID" "$HERMES_HOME/backups"
    fi
    if [ -n "${PROFILES:-}" ]; then
        for name in $(printf '%s' "$PROFILES" | tr ',' ' '); do
            dir="$HERMES_HOME/profiles/$name"
            if [ -f "$dir/config.yaml" ]; then
                chown "$USER_ID:$USER_ID" "$dir/config.yaml"
            fi
        done
    fi
fi

exit "$failed"
