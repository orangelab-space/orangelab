import { Application, config } from '@orangelab/pulumi';
import * as pulumi from '@pulumi/pulumi';

export class OpenThreadBorderRouter extends pulumi.ComponentResource {
    public readonly app: Application;

    constructor(name: string, opts?: pulumi.ResourceOptions) {
        super('orangelab:iot:OpenThreadBorderRouter', name, {}, opts);

        const device = config.require(name, 'device');
        const image = config.require(name, 'image');
        this.app = new Application(this, name, {
            oidc: { protectRoutes: true },
        }).addStorage();
        // The web UI has no login and can replace the Thread network, so it is
        // only served behind the OIDC middleware.
        const webEnabled = this.app.oidc !== undefined;

        this.app.addDeviceMount({ name: 'rcp', hostPath: device });
        this.app.addDeviceMount({ name: 'tun', hostPath: '/dev/net/tun' });
        this.app.addDeployment({
            env: {
                OT_REST_LISTEN_ADDR: '0.0.0.0',
                // The host network interface OTBR uses to reach the IP network.
                OT_INFRA_IF: config.require(name, 'OT_INFRA_IF'),
                OT_RCP_DEVICE: pulumi.interpolate`spinel+hdlc+uart://${device}?uart-baudrate=460800`,
                OT_THREAD_IF: 'wpan0',
                ...(webEnabled ? { OT_WEB_LISTEN_ADDR: '0.0.0.0' } : {}),
            },
            hostNetwork: true,
            image,
            ports: [
                { name: 'rest', port: 8081, exposure: 'internal' },
                ...(webEnabled
                    ? [{ name: 'web', port: 8080, exposure: 'internal' as const }]
                    : []),
            ],
            volumeMounts: [
                { mountPath: '/data' },
                { mountPath: device, name: 'rcp' },
                { mountPath: '/dev/net/tun', name: 'tun' },
            ],
            resources: {
                requests: { cpu: '10m', memory: '32Mi' },
                limits: { cpu: '100m', memory: '64Mi' },
            },
        });
        // Node firewalls reject host network ports from other nodes, so Traefik
        // reaches the UI through a proxy pod.
        // The UI's topology view calls the REST API on its own origin.
        if (webEnabled) {
            this.app.addHostNetworkProxy({
                targetPort: 8080,
                pathPorts: { '/api/*': 8081 },
            });
        }
    }
}
