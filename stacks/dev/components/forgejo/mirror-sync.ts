import { config, Metadata } from '@orangelab/pulumi';
import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMirrorRepositories, MirrorRepository } from './mirror-repositories';

export interface MirrorSyncArgs {
    appName: string;
    /** Public URL of this Forgejo instance, used to address its repositories. */
    endpointUrl: pulumi.Input<string>;
    metadata: Metadata;
    parent: pulumi.ComponentResource;
}

/** One direction: branches of `targetUrl` are fast-forwarded from `sourceUrl`. */
interface MirrorDirection {
    name: 'pull' | 'push';
    sourceUrl: pulumi.Input<string>;
    sourceToken?: pulumi.Input<string>;
    targetUrl: pulumi.Input<string>;
    targetToken: pulumi.Input<string>;
    branches: string[];
    /** Branches `default` must not resolve to, because the other side owns them. */
    excluded: string[];
}

interface MirrorSyncResources {
    credentials: Record<string, kubernetes.core.v1.Secret>;
    script: kubernetes.core.v1.ConfigMap;
}

/**
 * Keeps Forgejo repositories in step with a copy on another forge, with one
 * CronJob per repository. Fast-forward only; see forgejo.md for the behaviour.
 */
export function createMirrorSync(args: MirrorSyncArgs): kubernetes.batch.v1.CronJob[] {
    if (!config.requireBoolean(args.appName, 'mirrorSync/enabled')) return [];

    return getMirrorRepositories(args.appName).map(repository =>
        createCronJob(args, repository),
    );
}

function createCronJob(
    args: MirrorSyncArgs,
    repository: MirrorRepository,
): kubernetes.batch.v1.CronJob {
    const name = `${args.appName}-mirror-${repository.name}`;
    const metadata = { ...args.metadata.get({ component: 'mirror-sync' }), name };
    const directions = getDirections(args, repository);
    const resources = createResources(args, directions, metadata);

    return new kubernetes.batch.v1.CronJob(
        name,
        {
            metadata,
            spec: {
                schedule: config.require(args.appName, 'mirrorSync/schedule'),
                // Two concurrent runs would race on the same branches.
                concurrencyPolicy: 'Forbid',
                startingDeadlineSeconds: 300,
                successfulJobsHistoryLimit: 1,
                failedJobsHistoryLimit: 3,
                jobTemplate: {
                    spec: {
                        backoffLimit: 2,
                        activeDeadlineSeconds: 900,
                        // The history limits prune only the Job objects, not their pods.
                        ttlSecondsAfterFinished: 3600,
                        template: {
                            metadata: { labels: metadata.labels },
                            spec: createPodSpec(
                                directions,
                                resources,
                                config.require(args.appName, 'mirrorSync/image'),
                            ),
                        },
                    },
                },
            },
        },
        // Secrets are referenced by name, which the provider cannot infer an order from.
        { parent: args.parent, dependsOn: Object.values(resources.credentials) },
    );
}

/** The directions of a run, in the order they execute. */
function getDirections(
    { appName, endpointUrl }: MirrorSyncArgs,
    { name, local, remote, pull, push }: MirrorRepository,
): MirrorDirection[] {
    const localUrl = pulumi
        .output(endpointUrl)
        .apply(url => `${url.replace(/\/+$/, '')}/${local}.git`);
    const localToken = config.requireSecret(appName, 'mirrorSync/token');
    const ownToken = config.getSecret(appName, `mirrorSync/${name}/remoteToken`);

    const directions: MirrorDirection[] = [];
    if (pull.length > 0) {
        directions.push({
            name: 'pull',
            sourceUrl: remote,
            sourceToken: ownToken ?? config.getSecret(appName, 'mirrorSync/remoteToken'),
            targetUrl: localUrl,
            targetToken: localToken,
            branches: pull,
            excluded: [],
        });
    }
    if (push.length > 0) {
        directions.push({
            name: 'push',
            sourceUrl: localUrl,
            sourceToken: localToken,
            targetUrl: remote,
            targetToken:
                ownToken ?? config.requireSecret(appName, 'mirrorSync/remoteToken'),
            branches: push,
            excluded: pull,
        });
    }
    return directions;
}

/** One Secret per direction, and the script with a settings file per direction. */
function createResources(
    args: MirrorSyncArgs,
    directions: MirrorDirection[],
    metadata: ReturnType<Metadata['get']>,
): MirrorSyncResources {
    const data: Record<string, pulumi.Input<string>> = {
        'mirror-sync.sh': readFileSync(join(__dirname, 'mirror-sync.sh'), 'utf8'),
    };
    const credentials: MirrorSyncResources['credentials'] = {};
    for (const direction of directions) {
        data[`${direction.name}.env`] =
            pulumi.interpolate`SOURCE_URL=${direction.sourceUrl}
TARGET_URL=${direction.targetUrl}
BRANCHES=${direction.branches.join(',')}
EXCLUDED_BRANCHES=${direction.excluded.join(',')}
`;
        credentials[direction.name] = createCredential(args, metadata, direction);
    }

    return {
        credentials,
        script: new kubernetes.core.v1.ConfigMap(
            metadata.name,
            { metadata, data },
            { parent: args.parent, deleteBeforeReplace: true },
        ),
    };
}

function createCredential(
    args: MirrorSyncArgs,
    metadata: ReturnType<Metadata['get']>,
    { name: directionName, sourceToken, targetToken }: MirrorDirection,
): kubernetes.core.v1.Secret {
    const name = `${metadata.name}-${directionName}`;
    return new kubernetes.core.v1.Secret(
        name,
        {
            metadata: { ...metadata, name },
            stringData: {
                ...(sourceToken ? { SOURCE_TOKEN: sourceToken } : {}),
                TARGET_TOKEN: targetToken,
            },
        },
        { parent: args.parent, deleteBeforeReplace: true },
    );
}

function createPodSpec(
    directions: MirrorDirection[],
    resources: MirrorSyncResources,
    image: string,
): kubernetes.types.input.core.v1.PodSpec {
    const containers = directions.map(direction =>
        createContainer(direction, resources.credentials[direction.name], image),
    );

    return {
        restartPolicy: 'Never',
        securityContext: {
            runAsNonRoot: true,
            runAsUser: 65534,
            runAsGroup: 65534,
            seccompProfile: { type: 'RuntimeDefault' },
        },
        // In order, so a failed pull stops the push instead of being hidden by it.
        initContainers: containers.slice(0, -1),
        containers: containers.slice(-1),
        volumes: [
            { name: 'script', configMap: { name: resources.script.metadata.name } },
            { name: 'tmp', emptyDir: {} },
        ],
    };
}

function createContainer(
    direction: MirrorDirection,
    credential: kubernetes.core.v1.Secret,
    image: string,
): kubernetes.types.input.core.v1.Container {
    return {
        name: direction.name,
        image,
        command: ['/bin/sh', '/config/mirror-sync.sh', `/config/${direction.name}.env`],
        env: [{ name: 'HOME', value: '/tmp' }],
        envFrom: [{ secretRef: { name: credential.metadata.name } }],
        volumeMounts: [
            { name: 'script', mountPath: '/config', readOnly: true },
            { name: 'tmp', mountPath: '/tmp' },
        ],
        resources: {
            requests: { cpu: '50m', memory: '64Mi' },
            limits: { cpu: '500m', memory: '256Mi' },
        },
        securityContext: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ['ALL'] },
            readOnlyRootFilesystem: true,
        },
    };
}
