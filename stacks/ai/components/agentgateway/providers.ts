import { config } from '@orangelab/pulumi';
import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { ModelHealth } from './failover';

export const PROVIDER_TYPES = [
    'Anthropic',
    'Azure',
    'Baseten',
    'Bedrock',
    'Cerebras',
    'Cohere',
    'Copilot',
    'CoreWeave',
    'Custom',
    'Deepinfra',
    'Deepseek',
    'Fireworks',
    'Gemini',
    'Groq',
    'Huggingface',
    'Meta',
    'Mistral',
    'Nebius',
    'Ollama',
    'OpenAI',
    'Openrouter',
    'Perplexity',
    'TogetherAI',
    'Typesafe',
    'VertexAI',
    'XAI',
] as const;

export type ProviderType = (typeof PROVIDER_TYPES)[number];

export interface ModelDefinition {
    rates?: Record<string, string | number>;
    limits?: Record<string, unknown>;
}

export interface ProviderSpec {
    baseUrl: string;
    /**
     * Client-facing prefix of the model ids (`<prefix>/<model>`). Defaults to the
     * provider name; set it to group several providers under one name, e.g. one
     * provider per Hermes profile all reachable as `hermes/<profile>`.
     */
    clientPrefix: string;
    /** Model definitions keyed by upstream model name. */
    models: Record<string, ModelDefinition>;
    name: string;
    providerType: ProviderType;
    /** Static headers added to requests to this provider's models. */
    requestHeaders: Record<string, string>;
}

export class ProviderModels {
    public readonly specs: ProviderSpec[];
    private readonly secrets: Map<string, kubernetes.core.v1.Secret>;

    constructor(
        private readonly appName: string,
        private readonly namespace: pulumi.Input<string>,
        private readonly gatewayName: string,
        private readonly parent: pulumi.Resource,
        /**
         * Credentials the gateway mints for providers hosted by another component,
         * keyed by provider name. A name no provider declares is ignored: the
         * hosting component may be enabled without being routed through the gateway.
         */
        private readonly generatedKeys: Record<string, pulumi.Input<string>> = {},
        private readonly health?: ModelHealth,
    ) {
        this.specs = this.parseProviders();
        this.secrets = this.createSecrets();
    }

    createModels(gateway: pulumi.Resource): kubernetes.apiextensions.CustomResource[] {
        const resources: kubernetes.apiextensions.CustomResource[] = [];
        for (const provider of this.specs) {
            const providerSecret = this.secrets.get(provider.name);
            for (const model of Object.keys(provider.models)) {
                const clientName = `${provider.clientPrefix}/${model}`;
                resources.push(
                    new kubernetes.apiextensions.CustomResource(
                        toResourceName(`${this.appName}-model-${provider.name}-${model}`),
                        {
                            apiVersion: 'agentgateway.dev/v1alpha1',
                            kind: 'AgentgatewayModel',
                            metadata: {
                                name: toResourceName(`${provider.name}-${model}`),
                                namespace: this.namespace,
                            },
                            spec: {
                                baseURL: provider.baseUrl,
                                match: { model: clientName },
                                parentRefs: [
                                    {
                                        group: 'gateway.networking.k8s.io',
                                        kind: 'Gateway',
                                        name: this.gatewayName,
                                        sectionName: 'http',
                                    },
                                ],
                                policies: {
                                    ...(providerSecret
                                        ? {
                                              auth: {
                                                  secretRef: {
                                                      name: providerSecret.metadata.name,
                                                  },
                                              },
                                          }
                                        : {}),
                                    ...(this.health ? { health: this.health } : {}),
                                    ...(Object.keys(provider.requestHeaders).length > 0
                                        ? {
                                              headers: {
                                                  request: {
                                                      set: Object.entries(
                                                          provider.requestHeaders,
                                                      ).map(([name, value]) => ({
                                                          name,
                                                          value,
                                                      })),
                                                  },
                                              },
                                          }
                                        : {}),
                                    transformations: [
                                        {
                                            expression: `llmRequest.model.stripPrefix("${provider.clientPrefix}/")`,
                                            field: 'model',
                                        },
                                    ],
                                },
                                provider: provider.providerType,
                            },
                        },
                        {
                            dependsOn: providerSecret
                                ? [gateway, providerSecret]
                                : [gateway],
                            parent: this.parent,
                        },
                    ),
                );
            }
        }
        return resources;
    }

    private parseProviders(): ProviderSpec[] {
        const raw = config.requireObject(this.appName, 'providers');
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            throw new Error(
                `${this.appName}:providers must map provider names to {baseUrl, models}.`,
            );
        }

        const providers = Object.entries(raw as Record<string, unknown>)
            .map(([name, value]) => {
                if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
                    throw new Error(
                        `${this.appName}:providers has invalid name '${name}'.`,
                    );
                }
                if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                    throw new Error(
                        `${this.appName}:providers.${name} must be an object.`,
                    );
                }
                const { baseUrl, clientPrefix, models, providerType, requestHeaders } =
                    value as Record<string, unknown>;
                if (typeof baseUrl !== 'string' || !baseUrl) {
                    throw new Error(
                        `${this.appName}:providers.${name}.baseUrl must be a non-empty string.`,
                    );
                }
                if (
                    clientPrefix !== undefined &&
                    (typeof clientPrefix !== 'string' ||
                        !/^[a-z0-9][a-z0-9._-]*$/i.test(clientPrefix))
                ) {
                    throw new Error(
                        `${this.appName}:providers.${name}.clientPrefix must be a simple name.`,
                    );
                }
                const type = providerType ?? 'OpenAI';
                if (
                    typeof type !== 'string' ||
                    !(PROVIDER_TYPES as readonly string[]).includes(type)
                ) {
                    throw new Error(
                        `${this.appName}:providers.${name}.providerType must be one of ${PROVIDER_TYPES.join(', ')} (got "${String(providerType)}").`,
                    );
                }
                if (
                    typeof models !== 'object' ||
                    models === null ||
                    Array.isArray(models)
                ) {
                    throw new Error(
                        `${this.appName}:providers.${name}.models must map model names to {rates, limits}.`,
                    );
                }
                const parsedModels = Object.fromEntries(
                    Object.entries(models as Record<string, unknown>).map(
                        ([model, definition]) => [
                            model,
                            this.parseModelDefinition(name, model, definition),
                        ],
                    ),
                );
                if (Object.keys(parsedModels).length === 0) {
                    throw new Error(
                        `${this.appName}:providers.${name}.models must define at least one model.`,
                    );
                }
                return {
                    baseUrl: baseUrl.replace(/\/+$/, ''),
                    clientPrefix: clientPrefix ?? name,
                    models: parsedModels,
                    name,
                    providerType: type as ProviderType,
                    requestHeaders: this.parseRequestHeaders(name, requestHeaders),
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

        if (providers.length === 0) {
            throw new Error(
                `${this.appName}:providers must contain at least one provider.`,
            );
        }

        const clientIds = new Map<string, string>();
        for (const provider of providers) {
            for (const model of Object.keys(provider.models)) {
                const clientId = `${provider.clientPrefix}/${model}`;
                const owner = clientIds.get(clientId);
                if (owner) {
                    throw new Error(
                        `${this.appName}:providers.${owner} and providers.${provider.name} both publish '${clientId}'.`,
                    );
                }
                clientIds.set(clientId, provider.name);
            }
        }
        return providers;
    }

    private parseModelDefinition(
        provider: string,
        model: string,
        raw: unknown,
    ): ModelDefinition {
        if (!model) {
            throw new Error(
                `${this.appName}:providers.${provider}.models has an empty model name.`,
            );
        }
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            throw new Error(
                `${this.appName}:providers.${provider}.models.${model} must be an object.`,
            );
        }
        const { rates, limits } = raw as Record<string, unknown>;
        if (rates !== undefined) {
            if (typeof rates !== 'object' || rates === null || Array.isArray(rates)) {
                throw new Error(
                    `${this.appName}:providers.${provider}.models.${model}.rates must map rate names to numbers.`,
                );
            }
            for (const [name, value] of Object.entries(rates as Record<string, unknown>)) {
                if (
                    (typeof value !== 'number' || !Number.isFinite(value)) &&
                    typeof value !== 'string'
                ) {
                    throw new Error(
                        `${this.appName}:providers.${provider}.models.${model}.rates.${name} must be a number or numeric string.`,
                    );
                }
            }
        }
        if (
            limits !== undefined &&
            (typeof limits !== 'object' || limits === null || Array.isArray(limits))
        ) {
            throw new Error(
                `${this.appName}:providers.${provider}.models.${model}.limits must be a map.`,
            );
        }
        return {
            ...(rates !== undefined
                ? { rates: rates as Record<string, string | number> }
                : {}),
            ...(limits !== undefined
                ? { limits: limits as Record<string, unknown> }
                : {}),
        };
    }

    private parseRequestHeaders(
        provider: string,
        raw: unknown,
    ): Record<string, string> {
        if (raw === undefined) return {};
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
            throw new Error(
                `${this.appName}:providers.${provider}.requestHeaders must map header names to values.`,
            );
        }
        return Object.fromEntries(
            Object.entries(raw as Record<string, unknown>).map(([header, value]) => {
                if (!/^[a-z0-9-]+$/i.test(header)) {
                    throw new Error(
                        `${this.appName}:providers.${provider}.requestHeaders has invalid header name '${header}'.`,
                    );
                }
                if (typeof value !== 'string' || !value) {
                    throw new Error(
                        `${this.appName}:providers.${provider}.requestHeaders.${header} must be a non-empty string.`,
                    );
                }
                return [header, value];
            }),
        );
    }

    private createSecrets(): Map<string, kubernetes.core.v1.Secret> {
        const secrets = new Map<string, kubernetes.core.v1.Secret>();
        for (const provider of this.specs) {
            const apiKey =
                this.generatedKeys[provider.name] ??
                config.getSecret(this.appName, `${provider.name}/apiKey`);
            if (!apiKey) continue;
            secrets.set(
                provider.name,
                new kubernetes.core.v1.Secret(
                    `${this.appName}-${provider.name}`,
                    {
                        metadata: {
                            name: `${this.appName}-${provider.name}`,
                            namespace: this.namespace,
                        },
                        stringData: { Authorization: apiKey },
                        type: 'Opaque',
                    },
                    { parent: this.parent },
                ),
            );
        }
        return secrets;
    }
}

export function toResourceName(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
