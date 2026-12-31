import { config, InitContainerSpec } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddonContext, HermesAddon } from '../../addon';

/**
 * `gh` and git credentials. Hermes strips the token from tool shells, so gh
 * authenticates from its own file store; the git helper then uses that login.
 * The addon is constructed only while `github/enabled` is set, which also makes
 * the token required.
 */
export class Github implements HermesAddon {
    readonly name = 'github';
    /** Where the addon's own ConfigMap volume is mounted: the install and login scripts. */
    readonly volumePath = '/opt/github';

    private readonly token: pulumi.Output<string>;

    constructor(private readonly ctx: AddonContext) {
        this.token = config.requireSecret(ctx.appName, 'github/GITHUB_TOKEN');
    }

    initContainers(): InitContainerSpec[] {
        return [this.install(), this.login()];
    }

    env(): Record<string, pulumi.Input<string> | undefined> {
        return {
            GH_CONFIG_DIR: `${this.ctx.dataPath}/.config/gh`,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
            GIT_CONFIG_VALUE_0: '!gh auth git-credential',
        };
    }

    secretFiles(): Record<string, pulumi.Input<string>> {
        return { 'github.env': pulumi.interpolate`GITHUB_TOKEN=${this.token}\n` };
    }

    /** The install and login scripts, seeded into the addon's own volume. */
    mountedFiles(): Record<string, pulumi.Input<string>> {
        const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');
        return {
            'install-gh.sh': read('install-gh.sh'),
            'login-gh.sh': read('login-gh.sh'),
        };
    }

    private install(): InitContainerSpec {
        const { appName, dataPath, runtimeUserId } = this.ctx;
        return {
            name: 'install-gh',
            image: config.require('orangelab', 'alpine/image'),
            command: ['sh', `${this.volumePath}/install-gh.sh`],
            env: {
                DATA_PATH: dataPath,
                GH_VERSION: config.require(appName, 'github/ghVersion'),
                USER_ID: String(runtimeUserId),
            },
            volumeMounts: [
                { mountPath: dataPath },
                { name: this.name, mountPath: this.volumePath, readOnly: true },
            ],
        };
    }

    private login(): InitContainerSpec {
        const { dataPath, image, runtimeUserId } = this.ctx;
        return {
            name: 'login',
            image,
            command: ['sh', `${this.volumePath}/login-gh.sh`],
            env: {
                GH_BIN: `${dataPath}/.local/bin/gh`,
                GH_CONFIG_DIR: `${dataPath}/.config/gh`,
            },
            envSecret: { GITHUB_TOKEN: this.token },
            runAsUser: runtimeUserId,
            volumeMounts: [
                { mountPath: dataPath },
                { name: this.name, mountPath: this.volumePath, readOnly: true },
            ],
            resources: {
                requests: { cpu: '10m', memory: '32Mi' },
                limits: { cpu: '500m', memory: '128Mi' },
            },
        };
    }
}
