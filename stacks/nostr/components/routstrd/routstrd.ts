import { Application, config } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'fs';
import { join } from 'path';

const TEE_MODES = ['off', 'auto', 'required'] as const;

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

        if (config.getBoolean(name, 'network/public')) {
            throw new Error(
                `${name}:network/public is not supported — routstrd has no HTTP authentication and would expose its Cashu wallet`,
            );
        }

        const teeMode = config.requireEnum(name, 'teeMode', TEE_MODES);
        const mintUrl = config.get(name, 'mintUrl');
        const installScript = readFileSync(
            join(__dirname, 'init', 'install-routstrd.sh'),
            'utf8',
        );

        this.app = new Application(this, name)
            .addStorage()
            .addConfigVolume({
                name: 'init',
                files: { 'install-routstrd.sh': installScript },
            })
            .addDeployment({
                command: [
                    'sh',
                    '-c',
                    'apk add --no-cache libstdc++ ca-certificates >/dev/null && exec /data/bin/routstrd daemon --host 0.0.0.0 --port 8008',
                ],
                ports: [{ name: 'http', port: 8008 }],
                volumeMounts: [{ mountPath: '/data' }],
                env: {
                    // Off the volume: the daemon is always PID 1, so a lock left by
                    // a crash would look like a live owner and block every restart.
                    COCOD_PID: '/tmp/cocod.pid',
                    HOME: '/data',
                    PATH: '/data/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
                    ROUTSTRD_DIR: '/data',
                    ROUTSTRD_LOG_LEVEL: config.getBoolean(name, 'debug')
                        ? 'debug'
                        : 'info',
                    ROUTSTRD_WALLET_DIR: '/data/wallet',
                    ROUTSTRD_WALLET_PID: '/tmp/routstrd-wallet.pid',
                },
                initContainers: [
                    {
                        name: 'install',
                        image: config.require(name, 'image'),
                        command: ['sh', '/init/install-routstrd.sh'],
                        env: {
                            DATA_PATH: '/data',
                            ...(mintUrl ? { ROUTSTRD_MINT_URL: mintUrl } : {}),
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
                ],
                healthCheck: {
                    httpGet: { path: '/health', port: 'http' },
                    startupFailureThreshold: 30,
                },
                resources: {
                    requests: { cpu: '100m', memory: '128Mi' },
                    limits: { cpu: '1', memory: '512Mi' },
                },
            });
    }

}
