#!/usr/bin/env python3
"""Prepare the marmot-agent home before the core and gateway start.

Existing connector homes are imported once (the import backs the home up and
validates the old allow-list; the deploy then owns settings.toml). A fresh
volume is seeded from hermes:marmot/privateKey with the old connector's
import-identity so the account keeps its npub. The launch profile's .env is
cleaned of the old connector's MARMOT_* settings and gets allow-all, since the
core now enforces who may prompt and approve.
"""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

MARMOT_ENV = re.compile(r'^\s*(?:export\s+)?MARMOT_[A-Za-z0-9_]*\s*=')


def has_identity(home: Path) -> bool:
    accounts = home / 'accounts'
    if not accounts.is_dir():
        return False
    found = False
    for name in sorted(accounts.glob('*/account.json')):
        try:
            record = json.loads(name.read_text(encoding='utf-8'))
        except (OSError, ValueError) as error:
            raise SystemExit(f'marmot: unreadable account record {name}: {error}')
        if record.get('local_signing') is True:
            found = True
    return found


def seed_identity(home: Path) -> None:
    secret = Path(os.environ['MARMOT_SECRET_PATH']) / 'private-key'
    binary = os.environ['WN_AGENT_BIN']
    dev = home / 'dev'
    dev.mkdir(parents=True, exist_ok=True)
    os.chmod(dev, 0o700)
    key_file = dev / 'import-identity.key'
    try:
        descriptor = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, 'wb') as handle:
            handle.write(secret.read_bytes())
        result = subprocess.run(
            [
                binary,
                'import-identity',
                '--home',
                str(home),
                '--label',
                'hermes-agent',
                '--identity-file',
                str(key_file),
                '--json',
            ],
            stdout=subprocess.DEVNULL,
            check=False,
        )
        if result.returncode != 0:
            raise SystemExit(
                'marmot: wn-agent import-identity failed; refusing to use a different identity'
            )
    finally:
        try:
            key_file.unlink()
        except FileNotFoundError:
            pass


def import_legacy(home: Path, settings: Path) -> None:
    binary = os.environ['MARMOT_AGENT_BIN']
    owner = os.environ['MARMOT_OWNER']
    result = subprocess.run(
        [
            binary,
            'import',
            str(home),
            '--harness',
            'hermes',
            '--owner',
            owner,
            '--settings',
            str(settings),
        ],
        check=False,
    )
    if result.returncode != 0:
        raise SystemExit('marmot: import of the existing connector home failed')


def write_private(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'wb') as handle:
            handle.write(content)
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def write_settings(settings: Path, seed: Path) -> None:
    write_private(settings, seed.read_bytes())


def clean_env(hermes_home: Path) -> None:
    target = hermes_home / '.env'
    try:
        lines = target.read_text(encoding='utf-8').splitlines()
    except FileNotFoundError:
        lines = []
    kept = [line for line in lines if not MARMOT_ENV.match(line)]
    kept.append('MARMOT_ALLOW_ALL_USERS=true')
    write_private(target, ('\n'.join(kept) + '\n').encode('utf-8'))


def main() -> None:
    home = Path(os.environ['MARMOT_HOME'])
    settings = Path(os.environ['MARMOT_SETTINGS'])
    hermes_home = Path(os.environ['HERMES_HOME'])
    seed_settings = Path(os.environ['MARMOT_SETTINGS_SEED'])
    media = Path(os.environ['MARMOT_MEDIA_PATH'])

    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(home, 0o700)
    # The core resolves files_from entries when it starts; create the voice
    # output directory first so Hermes auto-TTS files are accepted.
    (media / 'hermes_voice').mkdir(parents=True, exist_ok=True)

    existing = has_identity(home)
    if not existing:
        seed_identity(home)
    elif not settings.exists():
        import_legacy(home, settings)

    write_settings(settings, seed_settings)
    clean_env(hermes_home)


if __name__ == '__main__':
    main()
