#!/bin/sh
set -eu

# Env:
#   DATA_PATH             writable profile volume
#   USER_ID               uid/gid that owns the installed files
#   MARMOT_AGENT_VERSION  marmot-agent release to install, e.g. 0.2.0
#   SCRIPTS_PATH          read-only ConfigMap with the deploy-owned plugin overlay

bin="$DATA_PATH/.local/bin"
plugin="$DATA_PATH/plugins/marmot"
marker="$DATA_PATH/plugins/.marmot-version"
version="$MARMOT_AGENT_VERSION"
base="https://github.com/marmot-protocol/marmot-agents/releases/download/v$version"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$bin" "$DATA_PATH/plugins" "$DATA_PATH/marmot-agents"

# The prepare step runs as the runtime user before volume ownership is fixed.
chown "$USER_ID:$USER_ID" "$DATA_PATH/marmot-agents"
if [ ! -e "$DATA_PATH/.env" ]; then
    : > "$DATA_PATH/.env"
fi
chmod 600 "$DATA_PATH/.env"
chown "$USER_ID:$USER_ID" "$DATA_PATH/.env"

case "$(uname -m)" in
    x86_64) arch=x86_64 ;;
    aarch64) arch=aarch64 ;;
    *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

need_bin=1
if [ -x "$bin/marmot-agent" ] && [ "$(cat "$bin/.marmot-agent-version" 2>/dev/null)" = "$version" ]; then
    need_bin=0
fi
need_plugin=1
if [ -f "$plugin/plugin.yaml" ] && grep -qF "marmot-agent's local socket" "$plugin/plugin.yaml" && \
    [ "$(cat "$marker" 2>/dev/null)" = "$version" ] && [ -f "$plugin/_upstream_init.py" ]; then
    need_plugin=0
fi

if [ "$need_bin" -eq 0 ] && [ "$need_plugin" -eq 0 ]; then
    echo "marmot-agent $version already installed"
else
    name="marmot-agent-${arch}-unknown-linux-gnu.tar.gz"
    echo "Downloading $base/$name"
    wget -q -O "$work/$name" "$base/$name"
    wget -q -O "$work/SHA256SUMS" "$base/SHA256SUMS"
    grep "  $name$" "$work/SHA256SUMS" > "$work/$name.sha256"
    (cd "$work" && sha256sum -c "$name.sha256")
    tar -xzf "$work/$name" -C "$work"
    root="$work/marmot-agent-${arch}-unknown-linux-gnu"
    if [ "$need_bin" -eq 1 ]; then
        cp "$root/bin/marmot-agent" "$bin/marmot-agent"
        chmod 0755 "$bin/marmot-agent"
        echo "$version" > "$bin/.marmot-agent-version"
    fi
    if [ "$need_plugin" -eq 1 ]; then
        rm -rf "$plugin"
        mkdir -p "$plugin"
        cp -R "$root/python/marmot_hermes/." "$plugin/"
        cp "$plugin/__init__.py" "$plugin/_upstream_init.py"
        echo "$version" > "$marker"
    fi
fi

# Keep the upstream package entry point beside our wrapper so version bumps
# stay authoritative, then overlay the sender-id mapping on every start.
cp "$SCRIPTS_PATH/plugin-init.py" "$plugin/__init__.py"
cp "$SCRIPTS_PATH/plugin-sender-ids.py" "$plugin/sender_ids.py"

# The old connector is never run. Its import-identity command is kept solely
# to seed a fresh volume from hermes:marmot/privateKey so the account keeps its
# npub; the new core publishes the key package when it starts on that home.
seed_version=0.23.0
if [ ! -x "$bin/wn-agent" ] || [ "$(cat "$bin/.wn-agent-version" 2>/dev/null)" != "$seed_version" ]; then
    oldbase="https://github.com/marmot-protocol/mdk/releases/download/wn-agent-v$seed_version"
    oldname="wn-agent-linux-${arch}-${seed_version}.tar.gz"
    echo "Downloading $oldbase/$oldname"
    wget -q -O "$work/$oldname" "$oldbase/$oldname"
    wget -q -O "$work/$oldname.sha256" "$oldbase/$oldname.sha256"
    (cd "$work" && sha256sum -c "$oldname.sha256")
    tar -xzf "$work/$oldname" -C "$work"
    cp "$work/wn-agent-linux-${arch}/wn-agent" "$bin/wn-agent"
    chmod 0755 "$bin/wn-agent"
    echo "$seed_version" > "$bin/.wn-agent-version"
fi

chown -R "$USER_ID:$USER_ID" "$bin" "$DATA_PATH/plugins"
