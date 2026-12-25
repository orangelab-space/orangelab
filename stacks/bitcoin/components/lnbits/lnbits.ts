import {
    Application,
    config,
    createHexSecret,
    createPassword,
    requireOutput,
    ServicePort,
} from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export class LNBits extends pulumi.ComponentResource {
    public readonly app: Application;

    constructor(private readonly name: string, opts?: pulumi.ResourceOptions) {
        super('orangelab:bitcoin:LNBits', name, {}, opts);

        this.app = new Application(this, name, { oidc: {} }).addStorage();
        this.app.addConfigVolume({
            name: 'overrides',
            files: {
                'oidc.py': readFileSync(join(__dirname, 'oidc.py'), 'utf8'),
                'init-superuser.py': readFileSync(
                    join(__dirname, 'init-superuser.py'),
                    'utf8',
                ),
            },
        });
        this.createDeployment();
    }

    private createDeployment() {
        const oidc = this.app.oidc;
        const adminUi = config.requireBoolean(this.name, 'adminUi');
        const allowNewAccounts = config.requireBoolean(this.name, 'allowNewAccounts');
        const allowCustomLightningAddresses = config.requireBoolean(
            this.name,
            'allowCustomLightningAddresses',
        );
        const endpointUrl = this.app.network.getHttpEndpointInfo().url;
        const ports: ServicePort[] = [{ name: 'http', port: 5000 }];
        const authSecretKey =
            config.getSecret(this.name, 'AUTH_SECRET_KEY') ??
            createPassword(this, `${this.name}-auth-secret-key`);
        const superuserId =
            config.getSecret(this.name, 'superuser/id') ??
            createHexSecret(this, `${this.name}-superuser-id`, { bytes: 16 });
        const superuserUsername = config.require(this.name, 'superuser/username');
        const superuserPassword = config.requireSecret(
            this.name,
            'superuser/password',
        );
        const authAllowedMethods = oidc
            ? 'username-password,oidc-auth'
            : 'username-password';
        const oidcCustomIcon = oidc ? '/static/images/logos/lnbits.svg' : undefined;
        const oidcCustomOrg = oidc ? 'Pocket ID' : undefined;
        const oidcDiscoveryUrl = oidc
            ? requireOutput(
                  oidc.providerUrl,
                  `${this.name}: OIDC requires a deployed Pocket ID in the core stack, or set ${this.name}:auth/providerUrl.`,
              )
            : undefined;
        const nwcPairingUrl = config.getSecret(this.name, 'nwc/pairingUrl');
        const walletClass = nwcPairingUrl ? 'NWCWallet' : 'VoidWallet';

        this.app.addDeployment({
            ports,
            initContainers: [
                {
                    name: 'init-superuser',
                    image: config.require(this.name, 'image'),
                    command: [
                        'sh',
                        '-c',
                        'cd /app && /app/.venv/bin/python /overrides/init-superuser.py',
                    ],
                    env: {
                        AUTH_ALLOWED_METHODS: authAllowedMethods,
                        LNBITS_ADMIN_UI: adminUi ? 'true' : 'false',
                        LNBITS_ALLOW_CUSTOM_WALLET_LIGHTNING_ADDRESSES:
                            allowCustomLightningAddresses ? 'true' : 'false',
                        LNBITS_ALLOW_NEW_ACCOUNTS: allowNewAccounts
                            ? 'true'
                            : 'false',
                        LNBITS_BACKEND_WALLET_CLASS: walletClass,
                        LNBITS_BASEURL: pulumi.interpolate`${endpointUrl}/`,
                        LNBITS_DATA_FOLDER: '/app/data',
                        OIDC_CLIENT_CUSTOM_ICON: oidcCustomIcon ?? '',
                        OIDC_CLIENT_CUSTOM_ORG: oidcCustomOrg ?? '',
                        OIDC_CLIENT_ID: oidc?.clientId ?? '',
                        OIDC_DISCOVERY_URL: oidcDiscoveryUrl ?? '',
                        SUPERUSER_USERNAME: superuserUsername,
                        SUPER_USER: superuserId,
                    },
                    envSecret: {
                        AUTH_SECRET_KEY: authSecretKey,
                        NWC_PAIRING_URL: nwcPairingUrl,
                        OIDC_CLIENT_SECRET: oidc?.clientSecret,
                        SUPERUSER_PASSWORD: superuserPassword,
                    },
                    volumeMounts: [
                        { mountPath: '/app/data' },
                        { name: 'overrides', mountPath: '/overrides', readOnly: true },
                    ],
                    resources: {
                        requests: { cpu: '100m', memory: '256Mi' },
                        limits: { cpu: '1', memory: '1Gi' },
                    },
                },
            ],
            volumeMounts: [
                { mountPath: '/app/data' },
                {
                    name: 'overrides',
                    mountPath: '/app/lnbits/core/models/sso/oidc.py',
                    subPath: 'oidc.py',
                    readOnly: true,
                },
            ],
            env: {
                AUTH_ALLOWED_METHODS: authAllowedMethods,
                LNBITS_ADMIN_UI: adminUi ? 'true' : 'false',
                LNBITS_ALLOW_CUSTOM_WALLET_LIGHTNING_ADDRESSES:
                    allowCustomLightningAddresses ? 'true' : 'false',
                LNBITS_ALLOW_NEW_ACCOUNTS: allowNewAccounts ? 'true' : 'false',
                LNBITS_BACKEND_WALLET_CLASS: walletClass,
                LNBITS_BASEURL: pulumi.interpolate`${endpointUrl}/`,
                LNBITS_DATA_FOLDER: '/app/data',
                LNBITS_EXTENSIONS_PATH: '/app/data/extensions',
                // The Service named `lnbits` injects LNBITS_PORT=tcp://..., which
                // overrides the image's default port in the container command.
                LNBITS_HOST: '0.0.0.0',
                LNBITS_PORT: '5000',
                OIDC_CLIENT_CUSTOM_ICON: oidcCustomIcon,
                OIDC_CLIENT_CUSTOM_ORG: oidcCustomOrg,
                OIDC_CLIENT_ID: oidc?.clientId,
                OIDC_DISCOVERY_URL: oidcDiscoveryUrl,
                SUPER_USER: superuserId,
            },
            envSecret: {
                AUTH_SECRET_KEY: authSecretKey,
                NWC_PAIRING_URL: nwcPairingUrl,
                OIDC_CLIENT_SECRET: oidc?.clientSecret,
            },
            healthCheck: { httpGet: { path: '/api/v1/health' } },
            resources: {
                requests: { cpu: '100m', memory: '256Mi' },
                limits: { cpu: '1', memory: '1Gi' },
            },
        });
    }
}
