import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { createHash } from 'node:crypto';
import { ProviderSpec, ProviderType } from './providers';

const rateKeys = new Set([
    'cacheRead',
    'cacheWrite',
    'input',
    'inputAudio',
    'output',
    'outputAudio',
    'perAudioMinute',
    'perPage',
    'reasoning',
]);

const catalogProviderIds: Partial<Record<ProviderType, string>> = {
    Bedrock: 'aws.bedrock',
    Gemini: 'gcp.gemini',
    TogetherAI: 'togetherai',
    VertexAI: 'gcp.vertex_ai',
};

export interface ModelCatalog {
    sources: {
        configMap: {
            key: string;
            name: pulumi.Input<string>;
        };
    }[];
}

export class ModelCostCatalog {
    public readonly configMap?: kubernetes.core.v1.ConfigMap;

    constructor(
        private readonly appName: string,
        private readonly namespace: pulumi.Input<string>,
        private readonly parent: pulumi.Resource,
        providers: ProviderSpec[],
    ) {
        const modelCosts = buildModelCosts(providers);
        const catalog = JSON.stringify(normalizeModelCosts(modelCosts));
        const name = `${appName}-model-costs-${createHash('sha256')
            .update(catalog)
            .digest('hex')
            .slice(0, 8)}`;
        this.configMap = new kubernetes.core.v1.ConfigMap(
            name,
            {
                data: { 'catalog.json': catalog },
                metadata: { name, namespace },
            },
            { parent },
        );
    }

    get modelCatalog(): ModelCatalog | undefined {
        if (!this.configMap) return undefined;
        return {
            sources: [
                {
                    configMap: {
                        key: 'catalog.json',
                        name: this.configMap.metadata.name,
                    },
                },
            ],
        };
    }
}

function buildModelCosts(providers: ProviderSpec[]): Record<string, unknown> {
    const catalog: Record<string, { models: Record<string, unknown> }> = {};
    for (const provider of providers) {
        const providerId =
            catalogProviderIds[provider.providerType] ??
            provider.providerType.toLowerCase();
        const providerCatalog = (catalog[providerId] ??= { models: {} });
        for (const [model, definition] of Object.entries(provider.models)) {
            const entry = {
                rates: definition.rates ?? { input: 0, output: 0 },
                ...(definition.limits ? { limits: definition.limits } : {}),
            };
            const existing = providerCatalog.models[model];
            if (
                existing !== undefined &&
                JSON.stringify(existing) !== JSON.stringify(entry)
            ) {
                throw new Error(
                    `${provider.name} model '${model}' has different costs than another ${provider.providerType} provider; the shared cost catalog cannot distinguish them.`,
                );
            }
            providerCatalog.models[model] = entry;
        }
    }
    return {
        providers: Object.fromEntries(
            Object.entries(catalog).map(([providerId, entry]) => [
                providerId,
                { models: entry.models },
            ]),
        ),
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeModelCosts(value: unknown, inRates = false): unknown {
    if (Array.isArray(value)) {
        return value.map(item => normalizeModelCosts(item, inRates));
    }
    if (!isRecord(value)) return value;

    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
        if (inRates && rateKeys.has(key) && typeof child === 'number') {
            result[key] = String(child);
        } else if (key === 'cacheWriteDetails' && isRecord(child)) {
            result[key] = Object.fromEntries(
                Object.entries(child).map(([ttl, rate]) => [
                    ttl,
                    typeof rate === 'number' ? String(rate) : rate,
                ]),
            );
        } else {
            result[key] = normalizeModelCosts(child, inRates || key === 'rates');
        }
    }
    return result;
}
