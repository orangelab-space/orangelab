# Rotating the K3s token

Every node joins the cluster with the same K3s token. Rotate it if it was exposed,
or when someone who had it should no longer be able to add nodes.

Anyone who has the token and can reach the K3s API on port `6443` can join nodes and
download the cluster's private certificate keys. Rotating stops the old token from
working, but does not replace those keys. If it may already have been used, also see
[K3s certificate rotation](https://docs.k3s.io/cli/certificate).

Applications keep running, as restarting K3s does not stop its containers. `kubectl`
is unavailable while the server restarts. Plan to finish all nodes in one session: K3s
requires every agent to be restarted with the new token.

Run the commands on the management node, from the root of this repository. `<server>`
and `<agent>` are the names you use for SSH. The token is piped between commands, so it
is not printed.

## 1. Back up the server

K3s encrypts part of its database with the token, so a database backup can only be
restored with the token that was in use when it was made. Back up the whole machine, or
keep `/var/lib/rancher/k3s/server/token` together with the database.

## 2. Rotate the token

```sh
ssh root@<server> 'k3s token rotate && systemctl restart k3s'
kubectl get nodes
```

The old token is not needed: the command reads it from the server and generates a new one.

## 3. Save the new token

```sh
ssh root@<server> cat /var/lib/rancher/k3s/server/node-token | pulumi config set --secret k3s:agentToken
```

If you create virtual machines with
[`orangelab-proxmox`](https://github.com/orangelab-space/orangelab-proxmox), update its
token too, from that repository. Virtual machines read it only on first boot, so existing
ones are not changed or replaced:

```sh
ssh root@<server> cat /var/lib/rancher/k3s/server/node-token | pulumi config set --secret proxmox:k3sAgentToken
```

## 4. Update the agents

Run the install script again for each agent, one at a time. It replaces the stored token,
restarts the agent and upgrades K3s to the current stable version. An agent must not be
newer than the server, so [upgrade the server](https://docs.k3s.io/upgrades/manual) first
if it is behind.

```sh
./scripts/k3s-agent.sh <agent> | ssh root@<agent> bash

# Wait for Ready before continuing with the next node
kubectl get node <agent>
```

The script also applies the labels from `orangelab:nodes`. Taints are only applied when a
node first joins.

Alpine and ZimaOS nodes use their own scripts, see
[K3S agent](./install-k3s.md#k3s-agent).

## 5. Check and clean up

- All nodes should be `Ready` in `kubectl get nodes`.
- Nodes that were offline need step 4 before they can rejoin.
- If the server was an agent before, remove the unused `k3s-agent.service` and
  `k3s-agent.service.env` from `/etc/systemd/system`, as they contain the old token.
- Make a new backup of the server.
