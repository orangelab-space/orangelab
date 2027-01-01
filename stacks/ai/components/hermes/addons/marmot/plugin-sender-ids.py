"""Canonicalize marmot-agent's opaque person ids for Hermes profile routing.

marmot-agent gives every person an opaque id (`u-N`, and with 0.2.0's salted
state files also `u-<8 salt chars>-<n>`) and keeps the pubkey -> id mapping in
<home>/marmot-agent-state.json. Hermes's gateway.profile_routes matches user_id
exactly, so the plugin maps those ids to the person's lowercase hex pubkey at
every boundary where a sender or actor reaches Hermes. Unknown ids and a
missing or malformed state file are left unchanged, so they route to the
default profile instead of guessing.

The mapping is read through the core's atomic state replacement and refreshed
when the file's identity or metadata changes. Nothing from the state file is
logged.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

_STATE_FILE = "marmot-agent-state.json"
_HEX_PUBKEY = re.compile(r"^[0-9a-f]{64}$")
_SUPPORTED_PLUGIN_SERIES = "0.2."


def people_map(data) -> dict[str, str]:
    """Reverse a parsed state document's person map into opaque id -> pubkey."""
    if not isinstance(data, dict):
        return {}
    conversation = data.get("conversation")
    if not isinstance(conversation, dict):
        return {}
    people = conversation.get("people")
    if not isinstance(people, dict):
        return {}

    reverse: dict[str, str] = {}
    ambiguous: set[str] = set()
    for pubkey, opaque in people.items():
        if not isinstance(pubkey, str) or not _HEX_PUBKEY.fullmatch(pubkey):
            continue
        if not isinstance(opaque, str) or not opaque or _HEX_PUBKEY.fullmatch(opaque):
            continue
        previous = reverse.get(opaque)
        if previous is not None and previous != pubkey:
            ambiguous.add(opaque)
        else:
            reverse[opaque] = pubkey
    for opaque in ambiguous:
        reverse.pop(opaque, None)
    return reverse


class SenderIds:
    """Resolve opaque marmot-agent person ids to lowercase hex pubkeys."""

    def __init__(self, home, warn=None):
        self.path = None
        if home is not None and str(home) not in ("", "."):
            self.path = Path(home) / _STATE_FILE
        self.warn = warn or (lambda _kind: None)
        self._signature = None
        self._ids: dict[str, str] = {}
        self._reported_signature = None

    def _refresh(self) -> None:
        if self.path is None:
            self._ids = {}
            return
        try:
            stat = self.path.stat()
        except OSError:
            self._signature = None
            self._ids = {}
            return
        signature = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)
        if signature == self._signature:
            return
        self._signature = signature
        try:
            with self.path.open("r", encoding="utf-8") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            self._ids = {}
            if self._reported_signature != signature:
                self._reported_signature = signature
                self.warn("the sender identity state could not be read")
            return
        self._reported_signature = None
        self._ids = people_map(data)

    def resolve(self, sender_id):
        if (
            not isinstance(sender_id, str)
            or not sender_id
            or _HEX_PUBKEY.fullmatch(sender_id)
        ):
            return sender_id
        self._refresh()
        return self._ids.get(sender_id, sender_id)

    def sender(self, sender):
        if not isinstance(sender, dict):
            return sender
        original = sender.get("id")
        canonical = self.resolve(original)
        if canonical == original:
            return sender
        return {**sender, "id": canonical}

    def reply_to(self, reply):
        if not isinstance(reply, dict):
            return reply
        author = reply.get("author")
        if not isinstance(author, dict):
            return reply
        canonical = self.sender(author)
        if canonical is author:
            return reply
        return {**reply, "author": canonical}

    def by(self, params):
        if not isinstance(params, dict):
            return params
        original = params.get("by")
        canonical = self.sender(original)
        if canonical is original:
            return params
        return {**params, "by": canonical}


def _connector_ids(owner):
    return getattr(owner, "sender_ids", None)


def _adapter_ids(owner):
    connector = getattr(owner, "connector", None)
    return getattr(connector, "sender_ids", None)


def _patch_connector(connector_module) -> None:
    Connector = connector_module.Connector

    original_prompt = Connector.prompt

    async def prompt(self, params, *args, **kwargs):
        ids = _connector_ids(self)
        if ids is not None and isinstance(params, dict):
            original_sender = params.get("sender")
            sender = ids.sender(original_sender)
            if sender is not original_sender:
                params = {**params, "sender": sender}
            reply_to = params.get("reply_to")
            mapped_reply = ids.reply_to(reply_to)
            if mapped_reply is not reply_to:
                params = {**params, "reply_to": mapped_reply}
        return await original_prompt(self, params, *args, **kwargs)

    Connector.prompt = prompt

    original_is_owner = Connector.is_owner

    def is_owner(self, chat, person):
        ids = _connector_ids(self)
        if ids is not None:
            person = ids.resolve(person)
        return original_is_owner(self, chat, person)

    Connector.is_owner = is_owner

    original_type = Connector.type

    async def type_(self, chat, sender, *args, **kwargs):
        ids = _connector_ids(self)
        if ids is not None:
            sender = ids.sender(sender)
        return await original_type(self, chat, sender, *args, **kwargs)

    Connector.type = type_

    def answer_by(original):
        async def wrapped(self, params, *args, **kwargs):
            ids = _connector_ids(self)
            if ids is not None:
                params = ids.by(params)
            return await original(self, params, *args, **kwargs)

        return wrapped

    Connector.answer = answer_by(Connector.answer)
    Connector.control = answer_by(Connector.control)

    original_source_of = Connector.source_of

    def source_of(self, chat, session, by):
        ids = _connector_ids(self)
        if ids is not None:
            by = ids.sender(by)
        where, sender = original_source_of(self, chat, session, by)
        if ids is not None:
            sender = ids.sender(sender)
        return where, sender

    Connector.source_of = source_of

    original_key_of = Connector.key_of

    def key_of(self, chat, sender):
        ids = _connector_ids(self)
        if ids is not None:
            sender = ids.sender(sender)
        return original_key_of(self, chat, sender)

    Connector.key_of = key_of


def _patch_adapter(adapter_module) -> None:
    MarmotAdapter = adapter_module.MarmotAdapter

    original_init = MarmotAdapter.__init__

    def __init__(self, *args, **kwargs):
        original_init(self, *args, **kwargs)
        warn = getattr(self, "warn", None)
        self.connector.sender_ids = SenderIds(getattr(self, "home", None), warn)

    MarmotAdapter.__init__ = __init__

    original_build_source = getattr(MarmotAdapter, "build_source", None)
    if original_build_source is not None:

        def build_source(self, *args, **kwargs):
            ids = _adapter_ids(self)
            if ids is not None:
                if "user_id" in kwargs:
                    user_id = kwargs["user_id"]
                    canonical = ids.resolve(user_id)
                    if canonical != user_id:
                        kwargs = {**kwargs, "user_id": canonical}
                elif len(args) >= 4:
                    canonical = ids.resolve(args[3])
                    if canonical != args[3]:
                        args = (*args[:3], canonical, *args[4:])
            return original_build_source(self, *args, **kwargs)

        MarmotAdapter.build_source = build_source

    original_inject = MarmotAdapter.inject

    async def inject(self, chat, sender, message_id, text, reply_to, attachments=None):
        ids = _adapter_ids(self)
        if ids is not None:
            sender = ids.sender(sender)
            reply_to = ids.reply_to(reply_to)
        return await original_inject(
            self, chat, sender, message_id, text, reply_to, attachments=attachments
        )

    MarmotAdapter.inject = inject

    original_read_model_settings = MarmotAdapter.read_model_settings

    async def read_model_settings(self, chat, sender):
        ids = _adapter_ids(self)
        if ids is not None:
            sender = ids.sender(sender)
        return await original_read_model_settings(self, chat, sender)

    MarmotAdapter.read_model_settings = read_model_settings

    def actor_mapping(original):
        def wrapped(self, *args):
            ids = _adapter_ids(self)
            if ids is not None and args:
                actor = args[-1]
                canonical = ids.resolve(actor)
                if canonical != actor:
                    args = (*args[:-1], canonical)
            return original(self, *args)

        return wrapped

    MarmotAdapter.resolve_card = actor_mapping(MarmotAdapter.resolve_card)
    MarmotAdapter.resolve_question = actor_mapping(MarmotAdapter.resolve_question)
    MarmotAdapter.resolve_confirm = actor_mapping(MarmotAdapter.resolve_confirm)


def _check_contract(adapter_module, connector_module) -> None:
    version = getattr(adapter_module, "PLUGIN_VERSION", None)
    if not isinstance(version, str) or not version.startswith(_SUPPORTED_PLUGIN_SERIES):
        raise RuntimeError(
            f"marmot_hermes {version!r} is not supported by the OrangeLab sender-id "
            f"overlay (expected {_SUPPORTED_PLUGIN_SERIES}x); update plugin-sender-ids.py "
            "and its tests for the new plugin release."
        )
    missing = [
        f"Connector.{name}"
        for name in (
            "prompt",
            "is_owner",
            "type",
            "answer",
            "control",
            "source_of",
            "key_of",
        )
        if not callable(getattr(connector_module.Connector, name, None))
    ] + [
        f"MarmotAdapter.{name}"
        for name in (
            "inject",
            "read_model_settings",
            "resolve_card",
            "resolve_question",
            "resolve_confirm",
        )
        if not callable(getattr(adapter_module.MarmotAdapter, name, None))
    ]
    if missing:
        raise RuntimeError(
            "marmot_hermes does not have the expected plugin API: " + ", ".join(missing)
        )


def install() -> None:
    """Patch the upstream 0.2.x connector and adapter once, before registration."""
    from . import adapter, connector

    _check_contract(adapter, connector)
    if getattr(connector.Connector, "_orangelab_sender_ids_installed", False):
        return
    _patch_connector(connector)
    _patch_adapter(adapter)
    connector.Connector._orangelab_sender_ids_installed = True
