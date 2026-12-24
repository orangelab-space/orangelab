import { config } from '@orangelab/pulumi';
import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';

export interface ModelHealth {
    unhealthyCondition: string;
    eviction: { consecutiveFailures: number; duration: string };
}

/**
 * Treats configured non-5xx responses as unhealthy so failover virtual models
 * evict the primary target, and retries the request on the next priority.
 */
export class FailoverPolicy {
    public readonly modelHealth?: ModelHealth;
    private readonly condition?: string;

    constructor(
        private readonly appName: string,
        private readonly namespace: pulumi.Input<string>,
        private readonly gatewayName: string,
        private readonly parent: pulumi.Resource,
    ) {
        const codes = parseRetryStatusCodes(appName);
        if (codes.length === 0) return;
        this.condition = [
            'response.code >= 500',
            ...codes.map(code => `response.code == ${String(code)}`),
        ].join(' || ');
        this.modelHealth = {
            unhealthyCondition: this.condition,
            eviction: { consecutiveFailures: 1, duration: '30s' },
        };
    }

    attach(gateway: pulumi.Resource): void {
        if (!this.condition) return;
        new kubernetes.apiextensions.CustomResource(
            `${this.appName}-retry`,
            {
                apiVersion: 'agentgateway.dev/v1alpha1',
                kind: 'AgentgatewayPolicy',
                metadata: {
                    name: `${this.appName}-retry`,
                    namespace: this.namespace,
                },
                spec: {
                    targetRefs: [
                        {
                            group: 'gateway.networking.k8s.io',
                            kind: 'Gateway',
                            name: this.gatewayName,
                        },
                    ],
                    traffic: {
                        retry: {
                            attempts: 1,
                            condition: this.condition,
                        },
                    },
                },
            },
            { dependsOn: [gateway], parent: this.parent },
        );
    }
}

function parseRetryStatusCodes(appName: string): number[] {
    const raw = config.getObject(appName, 'retryStatusCodes');
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
        throw new Error(`${appName}:retryStatusCodes must be a YAML list of status codes.`);
    }
    const codes = (raw as unknown[]).map((item: unknown) => {
        const code: unknown =
            typeof item === 'string' && /^\d+$/.test(item.trim())
                ? Number(item.trim())
                : item;
        if (typeof code !== 'number' || !Number.isInteger(code) || code < 400 || code > 599) {
            throw new Error(
                `${appName}:retryStatusCodes has invalid HTTP status code '${String(item)}'.`,
            );
        }
        return code;
    });
    return [...new Set(codes)];
}
