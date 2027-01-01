"""OrangeLab wrapper around the upstream marmot_hermes plugin.

The upstream package is kept as _upstream_init.py so its version and register
function stay authoritative; this wrapper installs the deploy-owned sender id
mapping before the platform registers. See sender_ids.py.
"""

from . import _upstream_init as _upstream

__version__ = _upstream.__version__


def register(ctx):
    from . import sender_ids

    sender_ids.install()
    _upstream.register(ctx)
