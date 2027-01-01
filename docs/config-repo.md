# Stack config in a private repository

`Pulumi.<stack>.yaml` files describe your installation: hostnames, enabled apps and
encrypted secrets. This repository ignores them, so they exist only on the machine where
you run Pulumi. Keep them in a second, **private** repository to get history, a copy off
that machine, and changes through pull requests.

The files are linked into the folders where Pulumi reads them, so every `pulumi` command
works as before and `pulumi config set` writes straight to the private repository.

```
orangelab/                          # this repository
├── Pulumi.lab.yaml                 # link to core/Pulumi.lab.yaml
└── stacks/apps/Pulumi.lab-apps.yaml  # link to apps/Pulumi.lab-apps.yaml
orangelab-config/                   # private repository
├── core/Pulumi.lab.yaml
└── apps/Pulumi.lab-apps.yaml
```

State is not part of this. Back it up as described in
[Pulumi backend and state](./pulumi.md#backing-up).

## Setup

Create an empty **private** repository named `orangelab-config`, without a README, and
clone it next to this one. Then, from the root of this repository:

```sh
# Keep a copy until the setup is verified
tar -czf ~/stack-config-backup.tar.gz Pulumi.*.yaml stacks/*/Pulumi.*.yaml

# Look for plain-text secrets and an empty passphrase. Prints names, never values.
./scripts/config-check.sh

# Encrypt a setting it reports, from the folder of its stack
pulumi config set --secret <app>:<key>

# Move the files to ../orangelab-config and link them back, e.g. for core:
mkdir -p ../orangelab-config/core
mv Pulumi.lab.yaml ../orangelab-config/core/
ln -s ../orangelab-config/core/Pulumi.lab.yaml Pulumi.lab.yaml

# Module stacks use the same pattern:
mkdir -p ../orangelab-config/apps
mv stacks/apps/Pulumi.lab-apps.yaml ../orangelab-config/apps/
ln -s ../../../orangelab-config/apps/Pulumi.lab-apps.yaml \
    stacks/apps/Pulumi.lab-apps.yaml

# Repeat for the other module stacks, then expect the same result:
pulumi preview
```

Run the check again until every remaining `REVIEW` line is a setting you know is not
secret. It matches setting names, so it can miss a secret with an unusual name: read
through the diff before you commit.

```sh
cd ../orangelab-config
echo '*.bak.*' > .gitignore
git add .
git diff --cached
git commit -m "Add stack config"
git push -u origin HEAD
```

Delete `~/stack-config-backup.tar.gz` once the push is done.

### Passphrase

Anyone who can read the private repository can try to guess a weak passphrase offline. Use
a [random one](./pulumi.md#local-filesystem) and never commit it. To replace it, run this
in the folder of every stack **before the first commit**, because Git history keeps values
encrypted with the old one:

```sh
pulumi stack change-secrets-provider passphrase
```

Secrets that were already pushed in plain text or with a weak passphrase have to be
rotated. Removing them from the file is not enough.

## Daily use

Change settings with `pulumi config set` as usual, then commit in `orangelab-config`. Pull
both repositories before you deploy.

For a new stack, run `pulumi stack init` and set its config, then move the new file into
`orangelab-config/<module>/` and link it into `stacks/<module>/` as shown above.

## Changes through pull requests

Protect the default branch of `orangelab-config` so that only you can push and merge. Other
people and agents can then propose changes without the Pulumi state or the passphrase, by
editing plain settings in the YAML files on a branch.

- Add or change secrets yourself with `pulumi config set --secret`.
- If a setting needs new code, merge the code first.
- Nothing checks an edited file until the next preview, so run one before you deploy.

Merging does not deploy. Pull both repositories, then run this in the folder of each stack
that changed:

```sh
pulumi preview
pulumi up
```

## On another machine

Clone both repositories next to each other and link the files, for example:

```sh
ln -s ../orangelab-config/core/Pulumi.lab.yaml Pulumi.lab.yaml
ln -s ../../../orangelab-config/apps/Pulumi.lab-apps.yaml \
    stacks/apps/Pulumi.lab-apps.yaml
```

Point the links at the config repository's path if it is not next to this one. For another
repository with its stack file at the root, the same pattern applies:

```sh
ln -s ../orangelab-config/<name>/Pulumi.<stack>.yaml \
    ../<repo>/Pulumi.<stack>.yaml
```

`pulumi config` only works for a stack that exists in the backend you are logged in to.
Without the Pulumi state you can still edit plain settings in the YAML files and commit
them. Encrypting a secret or deploying needs the passphrase and the state.
