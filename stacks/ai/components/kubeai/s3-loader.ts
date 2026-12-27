import { config } from '@orangelab/pulumi';
import * as kubernetes from '@pulumi/kubernetes';
import * as pulumi from '@pulumi/pulumi';
import { ModelDefinition } from './model-config';

/** Directory of the node's model volume that holds the copies of S3 objects. */
const S3_CACHE_DIR = 's3';

interface S3LoaderArgs {
    appName: string;
    deadlineSeconds: number;
    definitions: ModelDefinition[];
    dependsOn: pulumi.Resource[];
    namespace: pulumi.Input<string>;
    parent: pulumi.Resource;
    storagePath: string;
    tolerations?: kubernetes.types.input.core.v1.Toleration[];
}

interface S3Model {
    /** Bucket and key prefix; the whole prefix is copied, projectors included. */
    dir: string;
    file: string;
}

// Mirror skips existing files by default, even truncated ones, and succeeds when
// the prefix is empty; hence the size comparison and the file check.
const loaderScript = `set -e
rc alias set models "$S3_ENDPOINT" "$S3_ACCESS_KEY" "$S3_SECRET_KEY" >/dev/null
mkdir -p "/model/${S3_CACHE_DIR}/$1"
rc mirror --overwrite --compare size "models/$1/" "/model/${S3_CACHE_DIR}/$1/"
if [ ! -s "/model/${S3_CACHE_DIR}/$1/$2" ]; then
  echo "s3://$1/$2 not found" >&2
  exit 1
fi`;

/** KubeAI serves s3:// with vLLM itself, but rejects it for llama.cpp. */
export function parseS3Model(definition: ModelDefinition): S3Model | undefined {
    if (definition.engine !== 'LlamaCpp') return undefined;
    const match = /^s3:\/\/([^/]+(?:\/[^/]+)+)\/([^/]+\.gguf)$/.exec(
        definition.url ?? '',
    );
    return match ? { dir: match[1], file: match[2] } : undefined;
}

export function s3ModelUrl(claimName: pulumi.Input<string>, model: S3Model) {
    return pulumi.interpolate`pvc://${claimName}/${S3_CACHE_DIR}/${model.dir}?model=${model.file}`;
}

/** One Job per llama.cpp model with an s3:// URL, keyed by model name. */
export function createS3Loaders(
    args: S3LoaderArgs,
): Map<string, kubernetes.batch.v1.Job> {
    const models = args.definitions.flatMap(definition => {
        const model = parseS3Model(definition);
        return model ? [{ definition, model }] : [];
    });
    const loaders = new Map<string, kubernetes.batch.v1.Job>();
    if (models.length === 0) return loaders;

    const secret = createCredentials(args);
    for (const { definition, model } of models) {
        loaders.set(definition.name, createJob(args, definition, model, secret));
    }
    return loaders;
}

function createCredentials(args: S3LoaderArgs): kubernetes.core.v1.Secret {
    const name = `${args.appName}-s3-loader`;
    return new kubernetes.core.v1.Secret(
        name,
        {
            metadata: { name, namespace: args.namespace },
            stringData: {
                S3_ENDPOINT: config.require(args.appName, 's3/endpoint'),
                S3_ACCESS_KEY: config.require(args.appName, 's3/accessKey'),
                S3_SECRET_KEY: config.requireSecret(args.appName, 's3/secretKey'),
            },
        },
        { dependsOn: args.dependsOn, parent: args.parent },
    );
}

function createJob(
    args: S3LoaderArgs,
    definition: ModelDefinition,
    model: S3Model,
    secret: kubernetes.core.v1.Secret,
): kubernetes.batch.v1.Job {
    const name = `${args.appName}-s3-loader-${definition.name}`;
    return new kubernetes.batch.v1.Job(
        name,
        {
            metadata: {
                // A failed copy is terminal; the next update replaces the Job.
                annotations: { 'pulumi.com/replaceUnready': 'true' },
                name,
                namespace: args.namespace,
            },
            spec: {
                activeDeadlineSeconds: args.deadlineSeconds,
                backoffLimit: 2,
                template: {
                    spec: {
                        containers: [loaderContainer(args.appName, model, secret)],
                        nodeSelector: { 'kubernetes.io/hostname': definition.node },
                        restartPolicy: 'Never',
                        securityContext: {
                            seLinuxOptions: { type: 'spc_t', level: 's0' },
                        },
                        ...(args.tolerations ? { tolerations: args.tolerations } : {}),
                        volumes: [
                            {
                                hostPath: {
                                    path: args.storagePath,
                                    type: 'DirectoryOrCreate',
                                },
                                name: 'models',
                            },
                        ],
                    },
                },
            },
        },
        {
            deleteBeforeReplace: true,
            dependsOn: args.dependsOn,
            parent: args.parent,
        },
    );
}

function loaderContainer(
    appName: string,
    model: S3Model,
    secret: kubernetes.core.v1.Secret,
): kubernetes.types.input.core.v1.Container {
    return {
        args: ['-c', loaderScript, 's3-loader', model.dir, model.file],
        command: ['/bin/sh'],
        env: [{ name: 'HOME', value: '/tmp' }],
        envFrom: [{ secretRef: { name: secret.metadata.name } }],
        image: config.require(appName, 's3/image'),
        name: 'loader',
        resources: { requests: { cpu: '100m', memory: '256Mi' } },
        securityContext: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ['ALL'] },
            readOnlyRootFilesystem: false,
            runAsGroup: 0,
            runAsUser: 0,
        },
        volumeMounts: [{ mountPath: '/model', name: 'models' }],
    };
}
