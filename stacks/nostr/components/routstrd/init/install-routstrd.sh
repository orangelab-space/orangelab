#!/bin/sh
set -eu

# Env:
#   DATA_PATH          writable data volume (/data)
#   ROUTSTRD_VERSION   routstrd release to install, e.g. 0.6.3
#   ROUTSTRD_MINT_URL  optional default Cashu mint override
#   ROUTSTRD_TEE_MODE  Enclava TEE routing policy: off | auto | required
#   AUTH_URL           optional auth proxy origin written to config.json authUrl

apk add --no-cache libstdc++ ca-certificates jq >/dev/null

bin="$DATA_PATH/bin"
version="$ROUTSTRD_VERSION"
base="https://github.com/Routstr/routstrd/releases/download/v$version"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$bin"

case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *)
        echo "unsupported architecture: $(uname -m)" >&2
        exit 1
        ;;
esac

if [ -x "$bin/routstrd" ] && [ "$(cat "$bin/.routstrd-version" 2>/dev/null || true)" = "$version" ]; then
    echo "routstrd $version already installed"
else
    name="routstrd-v${version}-linux-${arch}-musl.tar.gz"
    echo "Downloading $base/$name"
    wget -q -O "$work/$name" "$base/$name"
    wget -q -O "$work/SHA256SUMS" "$base/SHA256SUMS"
    grep "  ${name}\$" "$work/SHA256SUMS" > "$work/$name.sha256"
    (cd "$work" && sha256sum -c "$name.sha256")
    tar -xzf "$work/$name" -C "$work"
    cp "$work/routstrd" "$bin/routstrd"
    chmod 0755 "$bin/routstrd"
    echo "$version" > "$bin/.routstrd-version"
fi

export HOME="$DATA_PATH"
export ROUTSTRD_DIR="$DATA_PATH"
export ROUTSTRD_WALLET_DIR="$DATA_PATH/wallet"
export ROUTSTRD_WALLET_PID=/tmp/routstrd-wallet.pid
export COCOD_PID=/tmp/cocod.pid

# First boot: initialize the in-process Cashu wallet so the daemon does not
# crash-loop on a missing wallet/config.json. Onboarding prints the seed phrase
# on stdout, which must not reach the pod logs.
if [ ! -f "$ROUTSTRD_WALLET_DIR/config.json" ]; then
    echo "Initializing routstrd wallet and identity"
    "$bin/routstrd" onboard --skip-integration </dev/null >/dev/null
    "$bin/routstrd" stop </dev/null || true
fi

cfg="$ROUTSTRD_DIR/config.json"
if [ ! -f "$cfg" ]; then
    printf '{}\n' > "$cfg"
fi

jq --arg mode "$ROUTSTRD_TEE_MODE" --arg authUrl "${AUTH_URL:-}" \
    '.enclava = ((.enclava // {}) + {mode: $mode}) | .updateCheck = false |
     (if $authUrl != "" then .authUrl = $authUrl else del(.authUrl) end)' \
    "$cfg" > "$work/config.json"
mv "$work/config.json" "$cfg"

wallet_cfg="$ROUTSTRD_WALLET_DIR/config.json"
if [ -n "${ROUTSTRD_MINT_URL:-}" ]; then
    jq --arg mint "$ROUTSTRD_MINT_URL" '.defaultMintUrl = $mint' \
        "$wallet_cfg" > "$work/wallet-config.json"
    mv "$work/wallet-config.json" "$wallet_cfg"
fi

chmod 700 "$DATA_PATH"
chmod 600 "$cfg" "$wallet_cfg"
