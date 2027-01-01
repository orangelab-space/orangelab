import { config, mergeEndpointExports } from '@orangelab/pulumi';
import { Debug } from './components/debug/debug';
import { Forgejo } from './components/forgejo/forgejo';
import { ForgejoRunner } from './components/forgejo-runner/forgejo-runner';

if (config.isEnabled('debug')) {
    new Debug('debug');
}

const forgejo = config.isEnabled('forgejo') ? new Forgejo('forgejo') : undefined;

if (config.isEnabled('forgejo-runner')) {
    new ForgejoRunner('forgejo-runner', { forgejoUrl: forgejo?.clusterUrl });
}

export const endpoints = mergeEndpointExports(forgejo);
