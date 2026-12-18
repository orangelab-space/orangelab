import { config, InitContainerSpec } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddonContext, HermesAddon } from '../../addon';

/**
 * Buzz workspace connector. Hermes' bundled platform plugin joins the relay as
 * its own account, so `BUZZ_*` env is the whole configuration; only the CLI the
 * adapter shells out to has to land on the volume.
 */
export class Buzz implements HermesAddon {
    readonly name = 'buzz';
    /** Where the addon's own ConfigMap volume is mounted: scripts and the model merger. */
    readonly volumePath = '/opt/buzz';

    private readonly bin: string;

    constructor(private readonly ctx: AddonContext) {
        this.bin = `${ctx.dataPath}/.local/bin/buzz`;
    }

    /** Copies the CLI out of the sprig image, which carries it as a symlink to `sprig`. */
    initContainers(): InitContainerSpec[] {
        const { appName, dataPath, runtimeUserId } = this.ctx;
        const ownMount = {
            name: this.name,
            mountPath: this.volumePath,
            readOnly: true,
        };
        return [
            {
                name: 'install-cli',
                image: config.require(appName, 'buzz/cli/image'),
                command: ['sh', `${this.volumePath}/install-buzz-cli.sh`],
                env: {
                    DATA_PATH: dataPath,
                    USER_ID: String(runtimeUserId),
                },
                // The image runs as its own user, which cannot write the profile volume.
                runAsUser: 0,
                volumeMounts: [{ mountPath: dataPath }, ownMount],
            },
            {
                name: 'publish-nostr-profile',
                image: config.require(appName, 'buzz/cli/image'),
                command: ['sh', `${this.volumePath}/publish-nostr-profile.sh`],
                env: {
                    BUZZ_CLI: this.bin,
                    BUZZ_RELAY_URL: config.require(appName, 'buzz/relayUrl'),
                    DATA_PATH: dataPath,
                    // The CLI keeps nothing of its own; keep it off the volume.
                    HOME: '/tmp',
                    PROFILE_ABOUT: config.require(appName, 'buzz/profileAbout'),
                    PROFILE_NAME: config.require(appName, 'buzz/profileName'),
                    PROFILE_PICTURE: config.require(appName, 'buzz/profilePicture'),
                },
                // The adapter fails closed without a kind-0 profile, so the deploy
                // publishes one before the gateway starts. The key must not sit in
                // the pod spec, hence a secret rather than a plain env value.
                envSecret: {
                    BUZZ_PRIVATE_KEY: config.requireSecret(appName, 'buzz/privateKey'),
                },
                // The profile volume is chowned after the init containers run.
                runAsUser: 0,
                volumeMounts: [{ mountPath: dataPath }, ownMount],
            },
            {
                name: 'seed-channel-models',
                image: this.ctx.image,
                command: ['bash', `${this.volumePath}/seed-channel-models.sh`],
                env: {
                    ADDON_PATH: this.volumePath,
                    CHANNEL_MODELS: JSON.stringify(this.channelModels()),
                    DATA_PATH: dataPath,
                    HERMES_BIN: '/opt/hermes/.venv/bin/hermes',
                    PYTHON_BIN: '/opt/hermes/.venv/bin/python3',
                    USER_ID: String(runtimeUserId),
                },
                volumeMounts: [{ mountPath: dataPath }, ownMount],
                resources: {
                    requests: { cpu: '10m', memory: '64Mi' },
                    limits: { cpu: '200m', memory: '256Mi' },
                },
            },
        ];
    }

    /** The connector scripts and the model merger, seeded into the addon's own volume. */
    mountedFiles(): Record<string, pulumi.Input<string>> {
        const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');
        return {
            'install-buzz-cli.sh': read('install-buzz-cli.sh'),
            'merge-channel-models.py': read('merge-channel-models.py'),
            'publish-nostr-profile.sh': read('publish-nostr-profile.sh'),
            'seed-channel-models.sh': read('seed-channel-models.sh'),
        };
    }

    /**
     * Channel UUID to model id, merged into `platforms.buzz.channel_overrides`
     * on every start. `name` is only a label, so a UUID is never the sole hint.
     */
    private channelModels(): Record<string, string> {
        const appName = this.ctx.appName;
        const raw = config.getObject(appName, 'buzz/channelModels');
        if (raw === undefined) return {};
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
            throw new Error(
                `${appName}:buzz/channelModels must be a map of channel: model.`,
            );
        return Object.fromEntries(
            Object.entries(raw).map(([channel, value]) => {
                const model =
                    typeof value === 'string'
                        ? value
                        : (value as { model?: unknown } | undefined)?.model;
                if (typeof model !== 'string' || !model.trim())
                    throw new Error(
                        `${appName}:buzz/channelModels.${channel} needs a model id.`,
                    );
                return [channel, model.trim()];
            }),
        );
    }

    /** Relay, allowlist and CLI path; the adapter enables itself once these are set. */
    env(): Record<string, pulumi.Input<string> | undefined> {
        const appName = this.ctx.appName;
        return {
            BUZZ_ALLOWED_USERS: config
                .requireStringList(appName, 'buzz/allowedUsers')
                .join(','),
            BUZZ_CLI_PATH: this.bin,
            BUZZ_RELAY_URL: config.require(appName, 'buzz/relayUrl'),
        };
    }

    /** The agent's own identity on the relay: the only secret the adapter needs. */
    envSecret(): Record<string, pulumi.Input<string>> {
        return {
            BUZZ_PRIVATE_KEY: config.requireSecret(this.ctx.appName, 'buzz/privateKey'),
        };
    }
}
