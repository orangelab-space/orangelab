import { config, InitContainerSpec } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AddonContext, HermesAddon } from '../../addon';

// Home Assistant runs with hostNetwork on one node, so its Service endpoint is
// that node's Tailscale IP, unreachable from pods on other nodes. The in-cluster
// proxy Service sits on the same node and forwards to Home Assistant reliably.
const defaultUrl = 'http://home-assistant-proxy.home-assistant:8080';

function trimmed(value: string | undefined): string | undefined {
    const result = value?.trim();
    return result === '' ? undefined : result;
}

/**
 * Home Assistant: installs the official `homeassistant` plugin through Hermes'
 * plugin manager and configures it with a long-lived token. The wrapper maps
 * Pulumi config to the plugin's supported env and gateway platform options;
 * the adapter is off unless at least one watch filter is configured.
 */
export class Homeassistant implements HermesAddon {
    readonly name = 'homeassistant';
    /** Where the addon's own ConfigMap volume is mounted: the seeder script. */
    readonly volumePath = '/opt/homeassistant';

    private readonly url: string;
    private readonly token: pulumi.Output<string>;
    private readonly allowlist?: string;
    private readonly denylist?: string;
    private readonly maxEntities?: number;
    private readonly watchDomains: string[];
    private readonly watchEntities: string[];
    private readonly ignoreEntities: string[];
    private readonly cooldownSeconds?: number;
    private readonly deliver?: string;
    private readonly timezone?: string;
    private readonly reportUnavailable?: boolean;

    constructor(private readonly ctx: AddonContext) {
        const appName = ctx.appName;
        this.url = (config.get(appName, 'homeassistant/url') ?? defaultUrl)
            .trim()
            .replace(/\/+$/, '');
        if (!/^https?:\/\//.test(this.url)) {
            throw new Error(
                `${appName}:homeassistant/url must start with http:// or https://.`,
            );
        }
        this.token = config.requireSecret(appName, 'homeassistant/token').apply(value => {
            const token = value.trim();
            if (!token) {
                throw new Error(`${appName}:homeassistant/token must not be empty.`);
            }
            return token;
        });
        const allowlist = config.getStringList(appName, 'homeassistant/allowlist');
        this.allowlist =
            allowlist && allowlist.length > 0 ? allowlist.join(',') : undefined;
        const denylist = config.getStringList(appName, 'homeassistant/denylist');
        this.denylist = denylist && denylist.length > 0 ? denylist.join(',') : undefined;

        const maxEntities = config.getNumber(appName, 'homeassistant/maxEntities');
        if (maxEntities !== undefined) {
            if (!Number.isInteger(maxEntities) || maxEntities < 1) {
                throw new Error(
                    `${appName}:homeassistant/maxEntities must be a positive integer.`,
                );
            }
            this.maxEntities = maxEntities;
        }

        this.watchDomains =
            config.getStringList(appName, 'homeassistant/watchDomains') ?? [];
        this.watchEntities =
            config.getStringList(appName, 'homeassistant/watchEntities') ?? [];
        this.ignoreEntities =
            config.getStringList(appName, 'homeassistant/ignoreEntities') ?? [];

        const cooldown = config.getNumber(appName, 'homeassistant/cooldownSeconds');
        if (cooldown !== undefined) {
            if (!Number.isInteger(cooldown) || cooldown < 0) {
                throw new Error(
                    `${appName}:homeassistant/cooldownSeconds must be a non-negative integer.`,
                );
            }
            this.cooldownSeconds = cooldown;
        }
        this.deliver = trimmed(config.get(appName, 'homeassistant/deliver'));
        this.timezone = trimmed(config.get(appName, 'homeassistant/timezone'));
        this.reportUnavailable = config.getBoolean(
            appName,
            'homeassistant/reportUnavailable',
        );
    }

    initContainers(enabledPlugins: readonly string[]): InitContainerSpec[] {
        const { dataPath, image, runtimeUserId, seedPath } = this.ctx;
        return [
            {
                name: 'seed-plugin',
                image,
                command: ['sh', `${this.volumePath}/seed-homeassistant.sh`],
                env: {
                    HERMES_BIN: '/opt/hermes/.venv/bin/hermes',
                    HERMES_HOME: dataPath,
                    PLATFORM_CONFIG: JSON.stringify(this.platformBlock()),
                    PLUGINS: enabledPlugins.join(','),
                    PROFILES: this.ctx.profiles.join(','),
                    SEED_PATH: seedPath,
                    USER_NAME: 'hermes',
                    USER_ID: String(runtimeUserId),
                },
                volumeMounts: [
                    { mountPath: dataPath },
                    { name: 'config', mountPath: seedPath, readOnly: true },
                    { name: this.name, mountPath: this.volumePath, readOnly: true },
                ],
                // Plugin install and `hermes config set` load the CLI runtime.
                resources: {
                    requests: { cpu: '50m', memory: '128Mi' },
                    limits: { cpu: '1', memory: '768Mi' },
                },
            },
        ];
    }

    mountedFiles(): Record<string, pulumi.Input<string>> {
        return {
            'seed-homeassistant.sh': readFileSync(
                join(__dirname, 'seed-homeassistant.sh'),
                'utf8',
            ),
        };
    }

    files(): Record<string, pulumi.Input<string>> {
        // Every key is emitted even when empty so removing a config option clears
        // its previous value from the profile `.env` on the next start.
        const lines = [
            `HASS_URL=${this.url}`,
            `HASS_ENTITY_ALLOWLIST=${this.allowlist ?? ''}`,
            `HASS_ENTITY_DENYLIST=${this.denylist ?? ''}`,
            `HASS_MAX_ENTITIES=${this.maxEntities === undefined ? '' : String(this.maxEntities)}`,
        ];
        return { 'homeassistant.env': `${lines.join('\n')}\n` };
    }

    secretFiles(): Record<string, pulumi.Input<string>> {
        return {
            'homeassistant-token.env': pulumi.interpolate`HASS_TOKEN=${this.token}\n`,
        };
    }

    platforms(): Record<string, unknown> {
        return { homeassistant: this.platformBlock() };
    }

    /** Hermes loads the adapter and tools only when the plugin is named here. */
    plugins(): string[] {
        return ['homeassistant'];
    }

    private platformBlock(): Record<string, unknown> {
        const watching = this.watchDomains.length > 0 || this.watchEntities.length > 0;
        if (!watching) {
            // Without this explicit block HASS_TOKEN in .env auto-enables the
            // gateway platform, which then connects and drops every event.
            return { enabled: false };
        }
        const extra: Record<string, unknown> = { url: this.url };
        if (this.watchDomains.length > 0) extra.watch_domains = this.watchDomains;
        if (this.watchEntities.length > 0) extra.watch_entities = this.watchEntities;
        if (this.ignoreEntities.length > 0) extra.ignore_entities = this.ignoreEntities;
        if (this.cooldownSeconds !== undefined)
            extra.cooldown_seconds = this.cooldownSeconds;
        if (this.reportUnavailable !== undefined) {
            extra.report_unavailable = this.reportUnavailable;
        }
        if (this.deliver) extra.deliver = this.deliver;
        if (this.timezone) extra.timezone = this.timezone;
        return { enabled: true, extra };
    }
}
