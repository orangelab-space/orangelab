import { config, InitContainerSpec } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddonContext, HermesAddon } from '../../addon';

const soulFragment = readFileSync(join(__dirname, 'SOUL-fragment.md'), 'utf8');

/**
 * The agent's LNbits wallet through the REST API. The wallet keys are seeded
 * into the launch profile `.env`; the skill is installed for on-demand use.
 */
export class Lnbits implements HermesAddon {
    readonly name = 'lnbits';
    readonly volumePath = '/opt/lnbits';

    private readonly url: string;
    private readonly invoiceKey: pulumi.Output<string>;
    private readonly adminKey: pulumi.Output<string>;

    constructor(private readonly ctx: AddonContext) {
        this.url = config.require(ctx.appName, 'lnbits/url').replace(/\/+$/, '');
        this.invoiceKey = config.requireSecret(ctx.appName, 'lnbits/invoiceKey');
        this.adminKey = config.requireSecret(ctx.appName, 'lnbits/adminKey');
    }

    initContainers(): InitContainerSpec[] {
        const { dataPath, profiles, runtimeUserId } = this.ctx;
        return [
            {
                name: 'seed-skill',
                image: config.require('orangelab', 'alpine/image'),
                command: ['sh', `${this.volumePath}/seed-skill.sh`],
                env: {
                    ADDON_PATH: this.volumePath,
                    DATA_PATH: dataPath,
                    PROFILES: profiles.join(','),
                    USER_ID: String(runtimeUserId),
                },
                volumeMounts: [
                    { mountPath: dataPath },
                    { name: this.name, mountPath: this.volumePath, readOnly: true },
                ],
            },
        ];
    }

    mountedFiles(): Record<string, pulumi.Input<string>> {
        const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');
        return {
            'SKILL.md': read('SKILL.md'),
            'seed-skill.sh': read('seed-skill.sh'),
        };
    }

    env(): Record<string, pulumi.Input<string> | undefined> {
        return { LNBITS_URL: this.url };
    }

    secretFiles(): Record<string, pulumi.Input<string>> {
        return {
            'lnbits.env': pulumi.interpolate`LNBITS_INVOICE_KEY=${this.invoiceKey}
LNBITS_ADMIN_KEY=${this.adminKey}
`,
        };
    }

    soulFragment(): string {
        return soulFragment;
    }
}
