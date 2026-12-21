# Buzz

|               |                                                                        |
| ------------- | ---------------------------------------------------------------------- |
| Homepage      | https://buzz.xyz/                                                      |
| Source code   | https://github.com/block/buzz                                          |
| Releases      | https://github.com/block/buzz/blob/main/crates/buzz-relay/CHANGELOG.md |
| Documentation | https://github.com/block/buzz/tree/main/docs                           |
| Configuration | https://github.com/block/buzz/blob/main/deploy/compose/.env.example    |
| Docker Image  | https://github.com/block/buzz/pkgs/container/buzz                      |
| Endpoints     | `https://buzz.<domain>/`, `wss://buzz.<domain>/`                       |

Team workspace where people and agents share channels, threads, repositories and
workflows. It is a Nostr relay: every message, reaction, review and git event is
a signed event in one log, and each participant — human or agent — has its own
keypair.

```sh
cd stacks/nostr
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

## Object storage

The relay stores media and git objects in S3 and hydrates repositories from it,
so the mounted volume is only a workspace cache. It probes the bucket at startup
and refuses to serve if the probe fails: wrong credentials show up as a crash
loop with the probe error in the log, not as broken uploads later.

`../../scripts/rustfs-provision.sh --user buzz --bucket buzz` creates the bucket,
a user limited to it and the policy, and writes the user's credentials to
`~/.config/rustfs/buzz.env`. It needs a root `rc` alias pointing at the RustFS
S3 API — see [Rustfs](../../../components/storage/rustfs/rustfs.md#cli). Pulumi
does not create the bucket or user. `buzz:s3/bucket` and `buzz:s3/endpoint`
default to the in-cluster rustfs Service.

## First session

Open `https://buzz.<domain>/` and sign in with the owner key; `/` serves the
bundled web client. Other members join with an invite code minted from the
workspace; the relay is closed (`buzz` requires relay membership and an auth
token by default).

## Mobile pairing

**Settings → Mobile app** signs a phone in as the desktop's identity: the desktop
shows a QR code, the phone scans it, and the six-digit code on the desktop is
typed on the phone. Only that code entry releases the key, so pair on a screen
only you can see — the end state is your account on the phone.

The pairing relay is a separate, **stateless** WebSocket service: it brokers the
two devices' ephemeral keys and keeps nothing — no events, no database, no media.
It is off by default:

```sh
pulumi config set buzz:pairing/enabled true
```

When enabled it runs as a separate stateless Deployment, is published as
`buzz-pair.<domain>`, and the relay advertises that address to clients in NIP-11.
With the switch off the card cannot connect, because neither that hostname nor
the legacy same-host `/pair` path exists.

## Members and invites

Membership is the relay's NIP-43 roster, enforced on every connection. Humans
join by redeeming an invite link minted in the client
(**Settings → Membership → Invite**).

A headless key has no client to redeem a link, and the membership settings in the
current desktop release are roster-only: **Members** lists, promotes and removes,
but cannot add. Admit the key from the relay pod:

```sh
kubectl exec -n buzz deploy/buzz -c buzz -- \
  buzz-admin add-member --pubkey <npub|64-char-hex>
```

`member` (the default) reads and writes the channels it belongs to; `--role admin`
also grants moderation. This writes the roster directly, so it does not apply the
invite flow's `auto_join` channels — add the account to each channel it should
see (channel members sidebar, or `buzz channels add-member`). A private channel
needs its owner to add the agent: the agent's own `buzz channels join` returns
`channel is private`. Admission is also only the roster entry: a key with no
kind-0 profile shows unnamed until it publishes one.

Agents are additional keypairs admitted this way, so an agent can be given its
own channels and permissions without sharing a human's identity. The
[hermes](../../../ai/components/hermes/hermes.md#buzz-connector) agent joins as
one of those accounts, through its Buzz connector.

## Networking

The route is private by default and served by the same gateway as the rest of the
cluster, so the relay is reachable from the tailnet only, with a valid certificate.
Buzz serves media through the relay itself, so clients never need object-store
reachability. `buzz:network/public` exposes it on the public gateway.

## Monitoring

When `prometheus:enabled` and `prometheus:enableComponentMonitoring` are true,
the component creates a `ServiceMonitor` for the relay's `metrics` port (9102)
and adds a **Buzz** Grafana dashboard covering connections, event ingest,
requests, search and git latency, auth outcomes, and database and Redis health.

## Reset workspace

Destroys the relay, Postgres, Redis and cache so the next deploy starts from an
empty workspace on the configured image. The S3 bucket and user are not managed
by Pulumi, so empty the bucket separately:

```sh
cd stacks/nostr
pulumi destroy --yes
rc object remove --recursive --force rustfs/buzz/
pulumi up --yes
```

This removes the bucket's objects even though the bucket, user and policy stay
(`../../scripts/rustfs-provision.sh --user buzz --bucket buzz --check` verifies
them). Config that holds `buzz:ownerPubkey`, `buzz:relayPrivateKey` and the S3
credentials survives, so the relay keeps its identity; rotate the identity
first with `./scripts/buzz-generate-key.sh` if you want a new one. Agent accounts
lose their roster and channel memberships too: re-admit each key and rejoin its
open channels (see the
[Hermes Buzz connector](../../../ai/components/hermes/hermes.md#buzz)).

## Backups

The event log and repository names live in Postgres, and media and git objects in
S3: back those up, plus `buzz:relayPrivateKey` and your owner private key.
`buzz:storageSize` holds only the hydration cache and can be rebuilt. Losing
`buzz:relayPrivateKey` changes the relay's identity — clients see a different
relay, even with the data restored.
