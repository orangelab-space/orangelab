import {
    config,
    createHexSecret,
    EmptyVolumeSpec,
    InitContainerSpec,
    SidecarSpec,
    toHexPubkey,
    VolumeMount,
} from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddonContext, HermesAddon, ProfileRoute } from '../../addon';
import { getMarmotProfileRoutes } from './profile-routes';

const RELAYS = [
    'wss://relay.eu.whitenoise.chat',
    'wss://relay.us.whitenoise.chat',
];

/** A TOML basic string; JSON string escaping is accepted by TOML. */
function quote(value: string): string {
    return JSON.stringify(value);
}

/**
 * White Noise (Marmot/Nostr) connector: marmot-agent as a core sidecar plus the
 * Python platform plugin inside Hermes. The core owns the socket, allow-list and
 * account store; the plugin only carries chats between Hermes and that socket.
 *
 * One core serves the whole application and belongs to the launch profile;
 * messages reach named profiles through `gateway.profile_routes`. The account
 * home stays where the old connector kept it, so an upgrade keeps the identity
 * and every group. Both the binary and plugin are installed on the data volume,
 * so a fresh volume needs no manual step.
 */
export class Marmot implements HermesAddon {
    readonly name = 'marmot';

    readonly home: string;
    readonly socket: string;
    readonly bin: string;
    readonly settings: string;
    readonly sidecarName = 'marmot-agent';
    readonly mediaVolume = 'marmot-media';
    /** Where the core stages inbound files, shared with the gateway. */
    readonly mediaPath = '/opt/marmot-media';
    /** Where the addon's own ConfigMap volume is mounted; init steps read it. */
    readonly scriptsPath = '/opt/marmot';
    /** Where its Secret volume is mounted; only the prepare step reads the key. */
    readonly secretPath = '/opt/marmot-secret';
    readonly privateKey: pulumi.Output<string>;

    private readonly owner: string;
    private readonly people: string[];
    private readonly filesFrom: string[];

    constructor(private readonly ctx: AddonContext) {
        const appName = ctx.appName;
        // The home keeps the app name: its keypair is the shared account.
        this.home = `${ctx.dataPath}/marmot-agents/${ctx.appName}`;
        this.socket = `${this.home}/socket/marmot-agent.sock`;
        this.settings = `${this.home}/marmot-agent.toml`;
        this.bin = `${ctx.dataPath}/.local/bin/marmot-agent`;
        this.filesFrom = [
            `${ctx.dataPath}/workspace`,
            `${ctx.dataPath}/audio_cache`,
            `${ctx.dataPath}/cache/documents`,
            `${this.mediaPath}/hermes_voice`,
        ];

        this.owner = config.require(appName, 'marmot/owner').trim();
        const ownerHex = toHexPubkey(this.owner, `${appName}:marmot/owner`);
        const allowed = config
            .requireStringList(appName, 'marmot/allowedUsers')
            .map(entry => toHexPubkey(entry, `${appName}:marmot/allowedUsers`));
        this.people = [...new Set(allowed.filter(key => key !== ownerHex))];

        this.privateKey = (
            config.getSecret(appName, 'marmot/privateKey') ??
            createHexSecret(ctx.parent, `${appName}-marmot-private-key`)
        ).apply(value => {
            const key = value.trim().toLowerCase();
            if (!/^[0-9a-f]{64}$/.test(key)) {
                throw new Error(
                    `${appName}:marmot/privateKey must be a 64-character hex secret key.`,
                );
            }
            return key;
        });
    }

    /**
     * Installs the pinned marmot-agent release and plugin, verifying the tarball
     * against the release's SHA256SUMS, then prepares the home and settings.
     */
    initContainers(): InitContainerSpec[] {
        const { dataPath, image, runtimeUserId } = this.ctx;
        // The old connector's import-identity seeds a fresh volume from the
        // configured key; on an existing volume it migrates the old home once.
        return [
            {
                name: 'install',
                image: config.require('orangelab', 'alpine/image'),
                command: ['sh', `${this.scriptsPath}/install-marmot-agent.sh`],
                env: {
                    DATA_PATH: dataPath,
                    USER_ID: String(runtimeUserId),
                    MARMOT_AGENT_VERSION: config.require(
                        this.ctx.appName,
                        'marmot/version',
                    ),
                    SCRIPTS_PATH: this.scriptsPath,
                },
                volumeMounts: [
                    { mountPath: dataPath },
                    { name: this.name, mountPath: this.scriptsPath, readOnly: true },
                ],
            },
            {
                name: 'prepare',
                image,
                command: [
                    '/opt/hermes/.venv/bin/python3',
                    `${this.scriptsPath}/prepare-marmot.py`,
                ],
                env: {
                    DATA_PATH: dataPath,
                    HERMES_HOME: dataPath,
                    HOME: dataPath,
                    MARMOT_AGENT_BIN: this.bin,
                    MARMOT_HOME: this.home,
                    MARMOT_MEDIA_PATH: this.mediaPath,
                    MARMOT_OWNER: this.owner,
                    MARMOT_SECRET_PATH: this.secretPath,
                    MARMOT_SETTINGS: this.settings,
                    MARMOT_SETTINGS_SEED: `${this.scriptsPath}/settings.toml`,
                    WN_AGENT_BIN: `${dataPath}/.local/bin/wn-agent`,
                    XDG_CONFIG_HOME: `${dataPath}/.config`,
                },
                runAsUser: runtimeUserId,
                volumeMounts: [
                    { mountPath: dataPath },
                    { name: this.mediaVolume, mountPath: this.mediaPath },
                    { name: this.name, mountPath: this.scriptsPath, readOnly: true },
                    {
                        name: `${this.name}-secret`,
                        mountPath: this.secretPath,
                        readOnly: true,
                    },
                ],
                resources: {
                    requests: { cpu: '50m', memory: '64Mi' },
                    limits: { cpu: '1', memory: '512Mi' },
                },
            },
        ];
    }

    /** The core itself, running as the runtime user beside the gateway. */
    sidecars(): SidecarSpec[] {
        return [this.sidecar()];
    }

    emptyVolumes(): EmptyVolumeSpec[] {
        return [{ name: this.mediaVolume }];
    }

    volumeMounts(): VolumeMount[] {
        return [{ name: this.mediaVolume, mountPath: this.mediaPath }];
    }

    /**
     * The core stages inbound files under TMPDIR and the plugin reads the home
     * from `platforms.marmot.extra.home`; Hermes takes every user the core lets
     * through via the cleaned `.env`.
     */
    env(): Record<string, pulumi.Input<string> | undefined> {
        return {
            TMPDIR: this.mediaPath,
            // Auto-TTS writes under TMPDIR; keep it inside the image's write-safe root.
            HERMES_WRITE_SAFE_ROOT: `/opt/data:${this.mediaPath}`,
        };
    }

    /** The install and prepare scripts plus deploy-managed settings. */
    mountedFiles(): Record<string, pulumi.Input<string>> {
        const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');
        return {
            'install-marmot-agent.sh': read('install-marmot-agent.sh'),
            'plugin-init.py': read('plugin-init.py'),
            'plugin-sender-ids.py': read('plugin-sender-ids.py'),
            'prepare-marmot.py': read('prepare-marmot.py'),
            'settings.toml': this.settingsText(),
        };
    }

    /** The Pulumi-managed identity file the prepare step imports into an empty home. */
    mountedSecretFiles(): Record<string, pulumi.Input<string>> {
        return { 'private-key': this.privateKey };
    }

    /** The `platforms.marmot` block; the plugin reads `home` from `extra`. */
    platforms(): Record<string, unknown> {
        return {
            marmot: {
                enabled: true,
                extra: { home: this.home },
            },
        };
    }

    /** Hermes loads the adapter only when it is named in `plugins.enabled`. */
    plugins(): string[] {
        return ['marmot'];
    }

    profileRoutes(): ProfileRoute[] {
        return getMarmotProfileRoutes(this.ctx.appName, this.ctx.profiles);
    }

    private settingsText(): string {
        const name = config.require(this.ctx.appName, 'marmot/profileName').trim();
        if (!name) {
            throw new Error(`${this.ctx.appName}:marmot/profileName must not be empty.`);
        }
        const invited = `[${this.people.map(quote).join(', ')}]`;
        const prompt =
            this.people.length > 0
                ? `prompt = { people = ${invited} }`
                : 'prompt = "owner"';
        return [
            '# Deploy-managed by OrangeLab hermes:marmot/*; rewritten on every start.',
            `home = ${quote(this.home)}`,
            `name = ${quote(name)}`,
            `relays = [${RELAYS.map(quote).join(', ')}]`,
            `owner = ${quote(this.owner)}`,
            prompt,
            'approve = "owner"',
            `invite = ${invited}`,
            `files_from = [${this.filesFrom.map(quote).join(', ')}]`,
            '',
            '[connector]',
            '',
        ].join('\n');
    }

    private sidecar(): SidecarSpec {
        const { dataPath, image, runtimeUserId } = this.ctx;
        return {
            command: [this.bin, 'run', this.settings],
            env: {
                HOME: dataPath,
                TMPDIR: this.mediaPath,
                // The Hermes image sets XDG_RUNTIME_DIR to a root-only /tmp folder;
                // the core prefers it over TMPDIR for the attachment inbox.
                XDG_RUNTIME_DIR: this.mediaPath,
            },
            healthCheck: {
                exec: {
                    command: [
                        '/opt/hermes/.venv/bin/python3',
                        '-c',
                        [
                            'import socket',
                            's = socket.socket(socket.AF_UNIX)',
                            's.settimeout(2)',
                            `s.connect('${this.socket}')`,
                        ].join(';'),
                    ],
                },
            },
            image,
            name: this.sidecarName,
            resources: {
                limits: { cpu: '250m', memory: '384Mi' },
                requests: { cpu: '25m', memory: '64Mi' },
            },
            runAsGroup: runtimeUserId,
            runAsUser: runtimeUserId,
            volumeMounts: [
                { mountPath: dataPath },
                { name: this.mediaVolume, mountPath: this.mediaPath },
            ],
        };
    }
}
