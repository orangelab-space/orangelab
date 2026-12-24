# Nostr Stack

Nostr-based workspaces and relays.

**Prerequisite**: Core stack must be deployed first (network, storage and data
operators).

## Components

- [Buzz](./components/buzz/buzz.md) — Team workspace where humans and agents share rooms
- [Routstrd](./components/routstrd/routstrd.md) — OpenAI-compatible AI router over Nostr with Enclava TEE verification and Cashu payments

## Configure Applications

### Buzz

```sh
cd stacks/nostr
# Confirm cloudnative-pg from the core stack is installed
pulumi config set cloudnative-pg:enabled true

pulumi config set buzz:enabled true
# Optional: generate a keypair (prints Public key + Secret key; needs docker/podman)
./scripts/buzz-generate-key.sh
# Owner identity: your existing Nostr pubkey as npub1... or 64-char hex
pulumi config set buzz:ownerPubkey <npub1...|64-char-hex>
# Relay identity: your own 64-char hex secret key (e.g. openssl rand -hex 32),
# or the generated one. Keep it stable — a new key is a new relay identity.
pulumi config set buzz:relayPrivateKey <64-char-hex> --secret
# Bucket and bucket-scoped S3 user; writes credentials to ~/.config/rustfs/buzz.env
../../scripts/rustfs-provision.sh --user buzz --bucket buzz
. ~/.config/rustfs/buzz.env
pulumi config set buzz:s3/accessKey "$AWS_ACCESS_KEY_ID"
pulumi config set buzz:s3/secretKey "$AWS_SECRET_ACCESS_KEY" --secret

pulumi up
```

See [buzz.md](./components/buzz/buzz.md) for the object-store setup, the first
session and what to back up.

### Routstrd

```sh
cd stacks/nostr
pulumi config set routstrd:enabled true
# (Optional) Enclava TEE routing policy: off | auto | required
pulumi config set routstrd:teeMode auto
pulumi up
```

See [routstrd.md](./components/routstrd/routstrd.md) for wallet funding, TEE
provider inspection, and client setup.
