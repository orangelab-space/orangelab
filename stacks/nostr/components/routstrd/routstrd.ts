import { Application, config, toHexPubkey } from '@orangelab/pulumi';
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
                `${name}:network/public requires ${name}:auth/type=nostr — routstrd has no HTTP authentication and would expose its Cashu wallet`,
            );
        }

        const teeMode = config.requireEnum(name, 'teeMode', TEE_MODES);
        const mintUrl = config.get(name, 'mintUrl');
        const initScript = readFileSync(
            join(__dirname, 'init', 'install-routstrd.sh'),
            'utf8',
        );
        const authScript = readFileSync(
            join(__dirname, 'init', 'start-auth.sh'),
            'utf8',
        );

        this.app = new Application(this, name);
        this.app
            .addStorage()
            .addConfigVolume({
                name: 'init',
                files: {
                    'install-routstrd.sh': initScript,
                    'start-auth.sh': authScript,
                },
            });

        const authUrl = authMode ? this.app.network.getHttpEndpointInfo().url : undefined;
        const daemonEnv = this.daemonEnv();
        const initContainers = [
            {
                name: 'install',
                image: config.require(name, 'image'),
                command: ['sh', '/init/install-routstrd.sh'],
                env: {
                    DATA_PATH: '/data',
                    ...(mintUrl ? { ROUTSTRD_MINT_URL: mintUrl } : {}),
                    ...(authUrl ? { AUTH_URL: authUrl } : {}),
                    ROUTSTRD_TEE_MODE: teeMode,
                    ROUTSTRD_VERSION: config.require(name, 'version'),
                },
                volumeMounts: [
                    { mountPath: '/data' },
                    { name: 'init', mountPath: '/init', readOnly: true },
                ],
                // First boot runs the CLI and the daemon side by side.
                resources: {
                    requests: { cpu: '100m', memory: '128Mi' },
                    limits: { cpu: '1', memory: '512Mi' },
                },
            },
        ];

        if (authMode) {
            assert(authUrl, 'auth deployment requires a public endpoint URL');
            this.addAuthDeployment(authUrl, daemonEnv, initContainers);
        } else {
            this.addDirectDeployment(daemonEnv, initContainers);
        }
    }

    private requireAuthMode(): AuthMode | undefined {
        const value = config.get(this.name, 'auth/type');
        if (value === undefined) return undefined;
        if (!(AUTH_MODES as readonly string[]).includes(value)) {
            throw new Error(
                `${this.name}:auth/type must be one of ${AUTH_MODES.join(', ')} (got "${value}")`,
            );
        }
        return value as AuthMode;
    }

    private daemonEnv() {
        return {
            // Off the volume: the daemon is always PID 1, so a lock left by
            // a crash would look like a live owner and block every restart.
            COCOD_PID: '/tmp/cocod.pid',
            HOME: '/data',
            PATH: '/data/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
            ROUTSTRD_DIR: '/data',
            ROUTSTRD_LOG_LEVEL: config.getBoolean(this.name, 'debug')
                ? 'debug'
                : 'info',
            ROUTSTRD_WALLET_DIR: '/data/wallet',
            ROUTSTRD_WALLET_PID: '/tmp/routstrd-wallet.pid',
        };
    }

    private addDirectDeployment(
        daemonEnv: ReturnType<Routstrd['daemonEnv']>,
        initContainers: Parameters<Application['addDeployment']>[0]['initContainers'],
    ) {
        this.app.addDeployment({
            command: [
                'sh',
                '-c',
                'apk add --no-cache libstdc++ ca-certificates >/dev/null && exec /data/bin/routstrd daemon --host 0.0.0.0 --port 8008',
            ],
            ports: [{ name: 'http', port: 8008 }],
            volumeMounts: [{ mountPath: '/data' }],
            env: daemonEnv,
            initContainers,
            healthCheck: {
                httpGet: { path: '/health', port: 'http' },
                startupFailureThreshold: 30,
            },
            resources: DAEMON_RESOURCES,
        });
    }

    private addAuthDeployment(
        authUrl: pulumi.Input<string>,
        daemonEnv: ReturnType<Routstrd['daemonEnv']>,
        initContainers: Parameters<Application['addDeployment']>[0]['initContainers'],
    ) {
        const admins = this.adminPubkeys();
        this.app.addDeployment({
            image: config.require(this.name, 'auth/image'),
            command: ['sh', '/init/start-auth.sh'],
            ports: [{ name: 'http', port: 8008 }],
            volumeMounts: [
                { mountPath: '/data' },
                { name: 'init', mountPath: '/init', readOnly: true },
            ],
            env: {
                HOME: '/data',
                ROUTSTRD_AUTH_ADMIN_NPUBS: admins.join(','),
                ROUTSTRD_AUTH_HOST: '0.0.0.0',
                ROUTSTRD_AUTH_PORT: '8008',
                ROUTSTRD_AUTH_PUBLIC_URL: authUrl,
                ROUTSTRD_CONFIG_FILE: '/data/config.json',
                ROUTSTRD_DB_PATH: '/data/routstr.db',
                ROUTSTRD_DIR: '/data',
                ROUTSTRD_UPSTREAM: 'http://127.0.0.1:8009',
            },
            initContainers,
            healthCheck: {
                httpGet: { path: '/health', port: 'http' },
                startupFailureThreshold: 30,
            },
            resources: {
                requests: { cpu: '50m', memory: '64Mi' },
                limits: { cpu: '500m', memory: '256Mi' },
            },
            sidecars: [
                {
                    name: 'daemon',
                    image: config.require(this.name, 'image'),
                    command: [
                        'sh',
                        '-c',
                        'apk add --no-cache libstdc++ ca-certificates >/dev/null && exec /data/bin/routstrd daemon --host 127.0.0.1 --port 8009',
                    ],
                    env: daemonEnv,
                    volumeMounts: [{ mountPath: '/data' }],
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
                },
            ],
        });
    }

    private adminPubkeys(): string[] {
        const admins = config.getStringList(this.name, 'auth/allowAdmins') ?? [];
        if (admins.length === 0) {
            throw new Error(
                `${this.name}:auth/allowAdmins must list at least one npub or hex pubkey when auth is enabled`,
            );
        }
        return admins.map(value =>
            toHexPubkey(value, `${this.name}:auth/allowAdmins`),
        );
    }
}
