#!/bin/sh
set -eu

# Env:
#   HERMES_BIN       the gateway's own CLI
#   HERMES_HOME      the profile volume being seeded
#   PLATFORM_CONFIG  JSON `platforms.homeassistant` block (enabled/extra)
#   PLUGINS          plugins.enabled, the same list the launch profile loads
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

# Installed through Hermes' plugin manager so upstream updates and provenance
# stay managed; subsequent starts reuse the installed copy.
install_plugin "$HERMES_HOME"
set_config config set --force platforms.homeassistant "$PLATFORM_CONFIG"
set_config config set plugins.enabled \
    "[\"$(printf '%s' "$PLUGINS" | sed 's/,/","/g')\"]"

# The root fallback above writes config as root, so backups and configs may be
# root-owned; hand them back to the runtime user.
if [ -n "${USER_ID:-}" ]; then
    if [ -f "$HERMES_HOME/config.yaml" ]; then
        chown "$USER_ID:$USER_ID" "$HERMES_HOME/config.yaml"
    fi
    if [ -d "$HERMES_HOME/backups" ]; then
        chown -R "$USER_ID:$USER_ID" "$HERMES_HOME/backups"
    fi
fi

exit "$failed"
