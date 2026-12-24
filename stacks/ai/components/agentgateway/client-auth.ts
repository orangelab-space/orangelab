import { config, createPassword } from '@orangelab/pulumi';
import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { createHash } from 'node:crypto';

/** Client virtual API keys, key ConfigMap, and gateway auth/header policy. */
export class ClientAuth {
    public readonly apiKeys: Record<string, pulumi.Output<string>>;
    private readonly clients: string[];

    constructor(
        private readonly appName: string,
        private readonly namespace: pulumi.Input<string>,
        private readonly gatewayName: string,
        private readonly parent: pulumi.Resource,
    ) {
        this.clients = config.requireCommaSeparated(appName, 'clients');
        this.apiKeys = Object.fromEntries(
            this.clients.map(client => [
                client,
                createPassword(parent, `${appName}-${client}-key`, { length: 40 }),
            ]),
        );
    }

    attach(gateway: pulumi.Resource): void {
        this.createApiKeyConfigMap(gateway);
        this.createPolicy(gateway);
    }

    private createApiKeyConfigMap(gateway: pulumi.Resource): void {
        const data = pulumi
            .all(this.clients.map(client => this.apiKeys[client]))
            .apply(values =>
                Object.fromEntries(
                    values.map((value, index) => [
                        this.clients[index],
                        JSON.stringify({
                            keyHash: `sha256:${createHash('sha256').update(value).digest('hex')}`,
                            metadata: { user_id: this.clients[index] },
                        }),
                    ]),
                ),
            );

        new kubernetes.core.v1.ConfigMap(
            `${this.appName}-api-keys`,
            {
                data,
                metadata: {
                    labels: { 'agentgateway.dev/apikey': 'true' },
                    name: `${this.appName}-api-keys`,
                    namespace: this.namespace,
                },
            },
            { dependsOn: [gateway], parent: this.parent },
        );
    }

    private createPolicy(gateway: pulumi.Resource): void {
        new kubernetes.apiextensions.CustomResource(
            `${this.appName}-policy`,
            {
                apiVersion: 'agentgateway.dev/v1alpha1',
                kind: 'AgentgatewayPolicy',
                metadata: {
                    name: `${this.appName}-api`,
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
                        apiKeyAuthentication: {
                            configMapSelector: {
                                matchLabels: { 'agentgateway.dev/apikey': 'true' },
                            },
                            mode: 'Strict',
                        },
                    },
                },
            },
            { dependsOn: [gateway], parent: this.parent },
        );
    }
}
