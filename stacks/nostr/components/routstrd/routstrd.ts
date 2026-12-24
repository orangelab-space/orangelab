import {
    Application,
    config,
    InitContainerSpec,
    SidecarSpec,
    toHexPubkey,
} from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import assert from 'node:assert';
import { readFileSync } from 'fs';
import { join } from 'path';

const TEE_MODES = ['off', 'auto', 'required'] as const;
const AUTH_MODES = ['nostr'] as const;
type AuthMode = (typeof AUTH_MODES)[number];

const DAEMON_RESOURCES = {
    requests: { cpu: '100m', memory: '128Mi' },
    limits: { cpu: '1', memory: '512Mi' },
};

const HTTP_HEALTH_CHECK = {
    httpGet: { path: '/health', port: 'http' },
    startupFailureThreshold: 30,
};

/**
 * Routstr daemon: OpenAI-compatible AI routing proxy with an in-process Cashu
 * wallet, Nostr provider discovery, and Enclava TEE attestation verification.
 */
export class Routstrd extends pulumi.ComponentResource {
    public readonly app: Application;

    constructor(
        private name: string,
        opts?: pulumi.ResourceOptions,
    ) {
        super('orangelab:nostr:Routstrd', name, {}, opts);

        const authMode = this.requireAuthMode();
        if (config.getBoolean(name, 'network/public') && !authMode) {
            throw new Error(
                `${name}:network/public requires ${name}:auth=nostr — routstrd has no HTTP authentication and would expose its Cashu wallet`,
            );
        }

        const teeMode = config.requireEnum(name, 'teeMode', TEE_MODES);
        const mintUrl = config.get(name, 'mintUrl');
        const scripts = Object.fromEntries(
            ['install-routstrd.sh', 'start-auth.sh', 'start-daemon.sh'].map(file => [
                file,
                readFileSync(join(__dirname, 'init', file), 'utf8'),
            ]),
        );

        this.app = new Application(this, name);
        this.app.addStorage().addConfigVolume({ name: 'init', files: scripts });

        const authUrl = authMode ? this.app.network.getHttpEndpointInfo().url : undefined;
        const initContainers = [this.installContainer(teeMode, mintUrl, authUrl)];

        if (authMode) {
            assert(authUrl, 'auth deployment requires a public endpoint URL');
            this.addAuthDeployment(authUrl, initContainers);
        } else {
            this.addDirectDeployment(initContainers);
        }
    }

    private installContainer(
        teeMode: string,
        mintUrl: string | undefined,
        authUrl: pulumi.Input<string> | undefined,
    ): InitContainerSpec {
        return {
            name: 'install',
            image: config.require(this.name, 'image'),
            command: ['sh', '/init/install-routstrd.sh'],
            env: {
                DATA_PATH: '/data',
                ...(mintUrl ? { ROUTSTRD_MINT_URL: mintUrl } : {}),
                ...(authUrl ? { AUTH_URL: authUrl } : {}),
                ROUTSTRD_TEE_MODE: teeMode,
                ROUTSTRD_VERSION: config.require(this.name, 'version'),
            },
            volumeMounts: [
                { mountPath: '/data' },
                { name: 'init', mountPath: '/init', readOnly: true },
            ],
            // First boot runs the CLI and the daemon side by side.
            resources: DAEMON_RESOURCES,
        };
    }

    private requireAuthMode(): AuthMode | undefined {
        const value = config.get(this.name, 'auth');
        if (value === undefined) return undefined;
        if (!(AUTH_MODES as readonly string[]).includes(value)) {
            throw new Error(
                `${this.name}:auth unsupported value '${value}'. Use: ${AUTH_MODES.join(', ')}.`,
            );
        }
        return value as AuthMode;
    }

    private daemonEnv(host: string, port: number) {
        return {
            // Off the volume: the daemon is always PID 1, so a lock left by
            // a crash would look like a live owner and block every restart.
            COCOD_PID: '/tmp/cocod.pid',
            HOME: '/data',
            PATH: '/data/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
            ROUTSTRD_DIR: '/data',
            ROUTSTRD_HOST: host,
            ROUTSTRD_LOG_LEVEL: config.getBoolean(this.name, 'debug') ? 'debug' : 'info',
            ROUTSTRD_PORT: String(port),
            ROUTSTRD_WALLET_DIR: '/data/wallet',
            ROUTSTRD_WALLET_PID: '/tmp/routstrd-wallet.pid',
        };
    }

    private addDirectDeployment(initContainers: InitContainerSpec[]) {
        this.app.addDeployment({
            command: ['sh', '/init/start-daemon.sh'],
            ports: [{ name: 'http', port: 8008 }],
            volumeMounts: [
                { mountPath: '/data' },
                { name: 'init', mountPath: '/init', readOnly: true },
            ],
            env: this.daemonEnv('0.0.0.0', 8008),
            initContainers,
            healthCheck: HTTP_HEALTH_CHECK,
            resources: DAEMON_RESOURCES,
        });
    }

    private addAuthDeployment(
        authUrl: pulumi.Input<string>,
        initContainers: InitContainerSpec[],
    ) {
        this.app.addDeployment({
            image: config.require(this.name, 'auth/image'),
            command: ['sh', '/init/start-auth.sh'],
            ports: [{ name: 'http', port: 8008 }],
            volumeMounts: [
                { mountPath: '/data' },
                { name: 'init', mountPath: '/init', readOnly: true },
            ],
            env: this.authEnv(authUrl, this.adminPubkeys()),
            initContainers,
            healthCheck: HTTP_HEALTH_CHECK,
            resources: {
                requests: { cpu: '50m', memory: '64Mi' },
                limits: { cpu: '500m', memory: '256Mi' },
            },
            sidecars: [this.daemonSidecar()],
        });
    }

    private daemonSidecar(): SidecarSpec {
        return {
            name: 'daemon',
            image: config.require(this.name, 'image'),
            command: ['sh', '/init/start-daemon.sh'],
            env: this.daemonEnv('127.0.0.1', 8009),
            volumeMounts: [
                { mountPath: '/data' },
                { name: 'init', mountPath: '/init', readOnly: true },
            ],
            healthCheck: {
                exec: {
                    command: [
                        'wget',
                        '-q',
                        '-O',
                        '/dev/null',
                        'http://127.0.0.1:8009/health',
                    ],
                },
            },
            resources: DAEMON_RESOURCES,
        };
    }

    private authEnv(authUrl: pulumi.Input<string>, admins: string[]) {
        return {
            HOME: '/data',
            ROUTSTRD_AUTH_ADMIN_NPUBS: admins.join(','),
            ROUTSTRD_AUTH_HOST: '0.0.0.0',
            ROUTSTRD_AUTH_PORT: '8008',
            ROUTSTRD_AUTH_PUBLIC_URL: authUrl,
            ROUTSTRD_CONFIG_FILE: '/data/config.json',
            ROUTSTRD_DB_PATH: '/data/routstr.db',
            ROUTSTRD_DIR: '/data',
            ROUTSTRD_UPSTREAM: 'http://127.0.0.1:8009',
        };
    }

    private adminPubkeys(): string[] {
        const admins = config.getStringList(this.name, 'auth/allowedAdmins') ?? [];
        if (admins.length === 0) {
            throw new Error(
                `${this.name}:auth/allowedAdmins must list at least one npub or hex pubkey when auth is enabled`,
            );
        }
        return admins.map(value => toHexPubkey(value, `${this.name}:auth/allowedAdmins`));
    }
}
