import { config } from '@orangelab/pulumi';

export interface MirrorRepository {
    name: string;
    /** `owner/name` on this Forgejo instance. */
    local: string;
    remote: string;
    /** Branches the remote owns. */
    pull: string[];
    /** Branches Forgejo owns; `default` follows its default branch. */
    push: string[];
}

const REPLACED_KEYS = [
    'repository',
    'pullUrl',
    'pullBranches',
    'pushUrl',
    'pushBranches',
];

/** Validated entries of `<app>:mirrorSync/repositories`, a map keyed by name. */
export function getMirrorRepositories(appName: string): MirrorRepository[] {
    for (const key of REPLACED_KEYS) {
        config.assertNotConfigured(
            appName,
            `mirrorSync/${key}`,
            `${appName}:mirrorSync/${key} was removed. Describe each repository in ${appName}:mirrorSync/repositories and move pullToken/pushToken to ${appName}:mirrorSync/remoteToken.`,
        );
    }
    const key = `${appName}:mirrorSync/repositories`;
    const value = config.requireObject(appName, 'mirrorSync/repositories');
    if (!isRecord(value) || Object.keys(value).length === 0) {
        throw new Error(`${key} must be a map with at least one repository.`);
    }
    return Object.entries(value).map(([name, entry]) =>
        parseRepository(`${key}.${name}`, name, entry),
    );
}

function parseRepository(path: string, name: string, entry: unknown): MirrorRepository {
    // The name ends up in a CronJob name, which Kubernetes caps at 52 characters.
    if (!/^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/.test(name)) {
        throw new Error(
            `${path}: the name must be lowercase letters, digits or '-', up to 30.`,
        );
    }
    if (!isRecord(entry)) throw new Error(`${path} must be a map.`);
    const { local, remote, pull, push, ...unknown } = entry;
    if (Object.keys(unknown).length > 0) {
        throw new Error(`${path}: unknown setting ${Object.keys(unknown).join(', ')}.`);
    }
    if (typeof local !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(local)) {
        throw new Error(`${path}.local must be a repository as owner/name.`);
    }
    if (typeof remote !== 'string' || !/^https:\/\/[^\s@]+$/.test(remote)) {
        throw new Error(`${path}.remote must be an https URL without credentials.`);
    }
    const branches = {
        pull: parseBranches(`${path}.pull`, pull),
        push: parseBranches(`${path}.push`, push),
    };
    assertBranches(path, branches);
    return { name, local, remote, ...branches };
}

function parseBranches(path: string, value: unknown): string[] {
    if (value === undefined) return [];
    const branches =
        typeof value === 'string' ? value.split(',').map(item => item.trim()) : [];
    if (branches.length === 0 || branches.some(item => !/^[\w./-]+$/.test(item))) {
        throw new Error(`${path} must be comma-separated branch names (quote numbers).`);
    }
    return branches;
}

function assertBranches(
    path: string,
    { pull, push }: { pull: string[]; push: string[] },
) {
    if (pull.length + push.length === 0) {
        throw new Error(`${path} needs at least one branch in pull or push.`);
    }
    if (pull.includes('default')) {
        throw new Error(`${path}.pull: 'default' is only supported in push.`);
    }
    const shared = pull.filter(branch => push.includes(branch));
    if (shared.length > 0) {
        throw new Error(`${path}: ${shared.join(', ')} is listed in both pull and push.`);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
