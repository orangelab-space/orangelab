# Forgejo Runner

|               |                                                              |
| ------------- | ------------------------------------------------------------ |
| Source code   | https://code.forgejo.org/forgejo/runner                      |
| Releases      | https://code.forgejo.org/forgejo/runner/releases             |
| Documentation | https://forgejo.org/docs/latest/admin/actions/               |
| Configuration | https://forgejo.org/docs/latest/admin/actions/configuration/ |
| Security      | https://forgejo.org/docs/latest/admin/actions/security/      |

Runs [Forgejo Actions](https://forgejo.org/docs/latest/user/actions/) jobs for the
[Forgejo](../forgejo/forgejo.md) in this stack, such as tests on pull requests or building
and publishing images. Each job runs in its own container and can use Docker.

It is meant for trusted code: see [Security](#security) before you connect it to a
repository that others can push to.

## Installation

Create the runner in Forgejo first: **Settings → Actions → Runners → Create new runner**,
in your user, organization or repository settings. Forgejo shows a UUID and a token.

```sh
cd stacks/dev

pulumi config set forgejo-runner:enabled true
pulumi config set forgejo-runner:uuid <uuid>
pulumi config set forgejo-runner:token <token> --secret

# (Optional) Keep it on, or off, certain nodes
pulumi config set forgejo-runner:requiredNodeLabel kubernetes.io/hostname=<node>
pulumi config set forgejo-runner:excludeNodeLabel kubernetes.io/hostname=<node>

# (Optional) Disk space for images and jobs. The pod only starts on a node that has this much
pulumi config set forgejo-runner:storageLimit 20Gi

pulumi up
```

## Usage

Turn on **Actions** in the repository settings, put workflows in `.forgejo/workflows/` and
select the runner with `runs-on`:

```yaml
on: [pull_request]
jobs:
    test:
        runs-on: self-hosted
        steps:
            - uses: actions/checkout@v5
            - run: npm ci
            - run: npm test
```

Jobs run in `forgejo-runner:job/image`, which has Git, Node.js and Docker. A workflow can
pick another image with `container:` and start databases with `services:`.

Forgejo reads `.github/workflows/` when a repository has no `.forgejo/workflows/`. Add
`ubuntu-latest` to `forgejo-runner:labels` if you want those jobs to run here too.

Jobs run one at a time. A job that uses up the disk space fails and the pod is replaced,
which also clears the image cache. Images older than a day are cleaned up daily.

## Building images

Add the registry password as a secret in the repository settings, under **Actions →
Secrets**. This example pushes to [Zot](../../../../components/network/zot/zot.md), and works
the same for any other registry:

```yaml
on:
    push:
        branches: [main]
jobs:
    image:
        runs-on: self-hosted
        steps:
            - uses: actions/checkout@v5
            - run: echo "${{ secrets.REGISTRY_PASSWORD }}" | docker login registry.<domain> -u admin --password-stdin
            - run: docker build --push -t registry.<domain>/apps/myapp:${{ github.sha }} .
```

The registry needs a trusted certificate and a name that pods can resolve.

## Security

Docker needs a **privileged** pod. Anyone who can push to a repository that uses this runner
can run any code on it, and can take over the node. Jobs can also reach the cluster network
and your LAN.

- Register it only for repositories whose writers you trust with the cluster.
- Pull requests from forks wait for approval the first time a user opens one. Read the
  changes before you approve.
