import { Application, config, SidecarSpec } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';
import assert from 'node:assert';

const DOCKER_SOCKET = '/run/docker/docker.sock';
const DOCKER_HOST = `unix://${DOCKER_SOCKET}`;

/** Runs Forgejo Actions jobs in containers, with Docker available to them. */
export class ForgejoRunner extends pulumi.ComponentResource {
    private readonly app: Application;

    constructor(
        private readonly appName: string,
        args: { forgejoUrl?: pulumi.Input<string> },
        opts?: pulumi.ComponentResourceOptions,
    ) {
        super('orangelab:dev:ForgejoRunner', appName, {}, opts);
        assert(args.forgejoUrl, `${appName}: set forgejo:enabled in this stack first.`);

        const storageLimit = config.require(appName, 'storageLimit');
        this.app = new Application(this, appName)
            .addConfigVolume({
                name: 'config',
                secretFiles: { 'config.yaml': this.createConfig(args.forgejoUrl) },
            })
            .addEmptyVolume({ name: 'docker-data', sizeLimit: storageLimit })
            .addEmptyVolume({ name: 'docker-socket' })
            .addDeployment({
                command: ['sh', '-c'],
                commandArgs: [
                    `until [ -S ${DOCKER_SOCKET} ]; do sleep 1; done
exec forgejo-runner daemon --config /config/config.yaml`,
                ],
                env: { DOCKER_HOST },
                runAsUser: 1000,
                volumeMounts: [
                    { name: 'config', mountPath: '/config', readOnly: true },
                    { name: 'docker-socket', mountPath: '/run/docker' },
                ],
                resources: {
                    requests: { cpu: '50m', memory: '64Mi' },
                    limits: { memory: '512Mi' },
                },
                sidecars: [this.createDockerSidecar(storageLimit)],
            });
    }

    /** JSON is valid YAML, which is what the runner reads. */
    private createConfig(url: pulumi.Input<string>) {
        const jobImage = config.require(this.appName, 'job/image');
        return pulumi.jsonStringify({
            container: { docker_host: DOCKER_HOST },
            runner: {
                labels: config
                    .requireStringList(this.appName, 'labels')
                    .map(label => `${label}:docker://${jobImage}`),
            },
            server: {
                connections: {
                    forgejo: {
                        token: config.requireSecret(this.appName, 'token'),
                        url,
                        uuid: config.require(this.appName, 'uuid'),
                    },
                },
            },
        });
    }

    private createDockerSidecar(storageLimit: string): SidecarSpec {
        return {
            name: 'docker',
            image: config.require(this.appName, 'docker/image'),
            privileged: true,
            command: ['sh', '-c'],
            // Unused images would fill the disk over time. Containers need the MTU of
            // the pod network, which can be lower than Docker's default.
            commandArgs: [
                `while sleep 86400; do docker system prune --all --force --filter until=24h; done &
MTU=$(cat /sys/class/net/eth0/mtu)
exec dockerd-entrypoint.sh dockerd --host=$DOCKER_HOST --group=1000 \\
    --mtu="$MTU" --default-network-opt=bridge=com.docker.network.driver.mtu="$MTU"`,
            ],
            env: { DOCKER_HOST },
            healthCheck: { exec: { command: ['docker', 'info'] } },
            volumeMounts: [
                { name: 'docker-data', mountPath: '/var/lib/docker' },
                { name: 'docker-socket', mountPath: '/run/docker' },
            ],
            // Requesting the whole limit keeps the pod off nodes with a smaller disk.
            resources: {
                requests: {
                    cpu: '100m',
                    memory: '256Mi',
                    'ephemeral-storage': storageLimit,
                },
                limits: { cpu: '4', memory: '8Gi' },
            },
        };
    }
}
