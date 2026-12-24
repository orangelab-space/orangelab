import { config, mergeEndpointExports } from '@orangelab/pulumi';
import { Buzz } from './components/buzz/buzz';
import { Routstrd } from './components/routstrd/routstrd';

const buzz = config.isEnabled('buzz') ? new Buzz('buzz') : undefined;
const routstrd = config.isEnabled('routstrd') ? new Routstrd('routstrd') : undefined;

export const endpoints = mergeEndpointExports(buzz, routstrd);

export const apps = {
    buzz: buzz
        ? {
              relayUrl: buzz.relayUrl,
          }
        : undefined,
};
