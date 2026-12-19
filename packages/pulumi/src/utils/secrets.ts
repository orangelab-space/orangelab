import * as pulumi from '@pulumi/pulumi';
import * as random from '@pulumi/random';

/**
 * Generates a sensitive random password parented to `scope`.
 *
 * `name` becomes the Pulumi logical resource name and must stay stable for a
 * given password; changing it (or `scope`) recreates the resource and rotates
 * the value.
 */
export function createPassword(
    scope: pulumi.Resource,
    name: string,
    args?: { length?: number },
): pulumi.Output<string> {
    return new random.RandomPassword(
        name,
        { length: args?.length ?? 32, special: false },
        { parent: scope },
    ).result;
}

/** Generates a lowercase hex secret of `bytes` random bytes (2 chars per byte). */
export function createHexSecret(
    scope: pulumi.Resource,
    name: string,
    args?: { bytes?: number },
): pulumi.Output<string> {
    return new random.RandomBytes(name, { length: args?.bytes ?? 32 }, { parent: scope })
        .hex;
}
