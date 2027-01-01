"""Unit tests for the deploy-owned Marmot sender-id canonicalization overlay."""

import asyncio
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

MODULE_PATH = Path(__file__).resolve().parent.parent / "plugin-sender-ids.py"
SPEC = importlib.util.spec_from_file_location("marmot_sender_ids", MODULE_PATH)
sender_ids = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sender_ids)

PUBKEY = "dd51eecdc87b17b3ab453b1d87431ebe6c352e6875524d785c275a7dbad4d288"
OTHER = "74dc43bc2d361bf70b74b6d5f3913bb7f313313c0e0d1ab94dc5c363e90f7f0e"
SALTED = "u-3f9a1c07-12"


def write_state(home: Path, people: dict):
    path = home / "marmot-agent-state.json"
    temp = home / ".marmot-agent-state.json.new"
    temp.write_text(json.dumps({"conversation": {"people": people}}), encoding="utf-8")
    temp.replace(path)


class PeopleMap(unittest.TestCase):
    def test_maps_opaque_ids_to_pubkeys(self):
        self.assertEqual(sender_ids.people_map({"conversation": {"people": {PUBKEY: "u-333"}}}), {"u-333": PUBKEY})
        self.assertEqual(
            sender_ids.people_map({"conversation": {"people": {PUBKEY: "u-333", OTHER: SALTED}}}),
            {"u-333": PUBKEY, SALTED: OTHER},
        )

    def test_rejects_malformed_or_ambiguous_state(self):
        self.assertEqual(sender_ids.people_map(None), {})
        self.assertEqual(sender_ids.people_map({"conversation": []}), {})
        self.assertEqual(sender_ids.people_map({"conversation": {"people": []}}), {})
        self.assertEqual(sender_ids.people_map({"conversation": {"people": {"not-a-key": "u-1"}}}), {})
        self.assertEqual(sender_ids.people_map({"conversation": {"people": {PUBKEY: ""}}}), {})
        self.assertEqual(sender_ids.people_map({"conversation": {"people": {PUBKEY: "u-1", OTHER: "u-1"}}}), {})


class Resolver(unittest.TestCase):
    def test_missing_and_malformed_state_fail_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            ids = sender_ids.SenderIds(home)
            self.assertEqual(ids.resolve("u-333"), "u-333")
            (home / "marmot-agent-state.json").write_text("{", encoding="utf-8")
            self.assertEqual(ids.resolve("u-333"), "u-333")

    def test_unknown_id_and_existing_hex_are_unchanged(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            write_state(home, {PUBKEY: "u-333"})
            ids = sender_ids.SenderIds(home)
            self.assertEqual(ids.resolve("u-9"), "u-9")
            self.assertEqual(ids.resolve(PUBKEY), PUBKEY)
            self.assertEqual(ids.resolve(SALTED), SALTED)

    def test_refreshes_after_atomic_state_replacement(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            ids = sender_ids.SenderIds(home)
            write_state(home, {PUBKEY: "u-333"})
            self.assertEqual(ids.resolve("u-333"), PUBKEY)
            write_state(home, {OTHER: "u-333"})
            self.assertEqual(ids.resolve("u-333"), OTHER)

    def test_sender_and_reply_copies_preserve_inputs(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            write_state(home, {PUBKEY: "u-333"})
            ids = sender_ids.SenderIds(home)
            original = {"id": "u-333", "name": "Sabina"}
            mapped = ids.sender(original)
            self.assertEqual(mapped, {"id": PUBKEY, "name": "Sabina"})
            self.assertEqual(original["id"], "u-333")
            self.assertIs(ids.sender(mapped), mapped)
            reply = {"message": "m-1", "author": original}
            mapped_reply = ids.reply_to(reply)
            self.assertEqual(mapped_reply["author"]["id"], PUBKEY)
            self.assertEqual(reply["author"]["id"], "u-333")
            self.assertIs(ids.reply_to(mapped_reply), mapped_reply)


class FakeConnector:
    def __init__(self):
        self.calls = []
        self.owners = {}

    async def prompt(self, params):
        self.calls.append(("prompt", params))
        if params.get("owners_chat") is True and params.get("from_owner") is True:
            self.owners[params["chat"]["id"]] = params["sender"]["id"]
        elif isinstance(params.get("chat"), dict):
            self.owners.pop(params["chat"]["id"], None)
        return params

    def is_owner(self, chat, person):
        return bool(person) and self.owners.get(chat) == person

    async def type(self, chat, sender, *args, **kwargs):
        self.calls.append(("type", sender))
        return sender

    async def answer(self, params, *args, **kwargs):
        self.calls.append(("answer", params))
        return params

    async def control(self, params, *args, **kwargs):
        self.calls.append(("control", params))
        return params

    def source_of(self, chat, session, by):
        return {"id": "c-1"}, {"id": by.get("id")}

    def key_of(self, chat, sender):
        return f"dm:{chat['id']}:{sender['id']}"


class FakeAdapter:
    PLUGIN_VERSION = "0.2.0"

    def __init__(self, home):
        self.home = Path(home)
        self.connector = FakeConnector()
        self.calls = []

    def build_source(self, chat_id, chat_name=None, chat_type="dm", user_id=None):
        self.calls.append(("build_source", user_id))
        return {"chat_id": chat_id, "user_id": user_id, "chat_type": chat_type}

    async def inject(self, chat, sender, message_id, text, reply_to, attachments=None):
        self.calls.append(("inject", sender, reply_to))
        return self.build_source(chat_id=chat["id"], user_id=sender["id"])

    async def read_model_settings(self, chat, sender):
        self.calls.append(("read_model_settings", sender))
        return self.build_source(chat_id=chat["id"], user_id=sender["id"])

    def resolve_card(self, session_key, choice, request_id, actor):
        self.calls.append(("resolve_card", actor))

    def resolve_question(self, clarify_id, text, actor):
        self.calls.append(("resolve_question", actor))

    def resolve_confirm(self, session_key, confirm_id, choice, actor):
        self.calls.append(("resolve_confirm", actor))


class BoundaryPatches(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addAsyncCleanup(self._cleanup)
        self.home = Path(self.folder.name)
        write_state(self.home, {PUBKEY: "u-333", OTHER: SALTED})
        connector_module = SimpleNamespace(Connector=type("PatchedConnector", (FakeConnector,), {}))
        adapter_module = SimpleNamespace(
            PLUGIN_VERSION="0.2.0",
            MarmotAdapter=type("PatchedAdapter", (FakeAdapter,), {}),
        )
        sender_ids._patch_connector(connector_module)
        sender_ids._patch_adapter(adapter_module)
        self.connector_module = connector_module
        self.adapter_module = adapter_module
        self.connector = connector_module.Connector()
        self.connector.sender_ids = sender_ids.SenderIds(self.home)
        self.adapter = adapter_module.MarmotAdapter(self.home)

    async def _cleanup(self):
        self.folder.cleanup()

    async def test_prompt_canonicalizes_before_owner_tracking(self):
        chat = {"id": "c-1", "group": False, "name": "Sabina"}
        sender = {"id": SALTED, "name": "Sabina"}
        reply = {"message": "m-0", "author": {"id": SALTED, "name": "Sabina"}}
        await self.connector.prompt(
            {
                "message": "m-1",
                "chat": chat,
                "sender": sender,
                "text": "hello",
                "owners_chat": True,
                "from_owner": True,
                "reply_to": reply,
            }
        )
        params = self.connector.calls[-1][1]
        self.assertEqual(params["sender"]["id"], OTHER)
        self.assertEqual(params["reply_to"]["author"]["id"], OTHER)
        self.assertEqual(sender["id"], SALTED)
        self.assertEqual(self.connector.owners["c-1"], OTHER)
        self.assertTrue(self.connector.is_owner("c-1", OTHER))
        self.assertTrue(self.connector.is_owner("c-1", SALTED))
        self.assertFalse(self.connector.is_owner("c-1", PUBKEY))

    async def test_connector_sender_and_actor_boundaries(self):
        await self.connector.type({"id": "c-1"}, {"id": SALTED, "name": "Sabina"})
        self.assertEqual(self.connector.calls[-1][1]["id"], OTHER)
        await self.connector.answer({"by": {"id": SALTED, "name": "Sabina"}})
        self.assertEqual(self.connector.calls[-1][1]["by"]["id"], OTHER)
        await self.connector.control({"by": {"id": SALTED, "name": "Sabina"}})
        self.assertEqual(self.connector.calls[-1][1]["by"]["id"], OTHER)
        self.assertEqual(self.connector.source_of({"id": "c-1"}, None, {"id": SALTED})[1]["id"], OTHER)
        self.assertEqual(self.connector.key_of({"id": "c-1"}, {"id": SALTED}), f"dm:c-1:{OTHER}")

    async def test_adapter_source_and_approval_actor_boundaries(self):
        await self.adapter.inject(
            {"id": "c-1"}, {"id": SALTED, "name": "Sabina"}, "m-1", "hello", {"author": {"id": SALTED}}
        )
        self.assertEqual(self.adapter.calls[-2][0], "inject")
        self.assertEqual(self.adapter.calls[-2][1]["id"], OTHER)
        self.assertEqual(self.adapter.calls[-2][2]["author"]["id"], OTHER)
        self.assertEqual(self.adapter.calls[-1], ("build_source", OTHER))
        await self.adapter.read_model_settings({"id": "c-1"}, {"id": SALTED, "name": "Sabina"})
        self.assertEqual(self.adapter.calls[-2][1]["id"], OTHER)
        self.assertEqual(self.adapter.calls[-1], ("build_source", OTHER))
        self.adapter.resolve_card("s", "once", "r", SALTED)
        self.adapter.resolve_question("q", "yes", SALTED)
        self.adapter.resolve_confirm("s", "c", "once", SALTED)
        self.assertEqual(
            [c[-1] for c in self.adapter.calls[-3:]],
            [OTHER, OTHER, OTHER],
        )

    async def test_build_source_canonicalizes_positional_user_id(self):
        source = self.adapter.build_source("c-1", None, "dm", SALTED)
        self.assertEqual(source["user_id"], OTHER)

    def test_contract_requires_supported_series_and_api(self):
        sender_ids._check_contract(self.adapter_module, self.connector_module)
        old = SimpleNamespace(
            PLUGIN_VERSION="0.1.0",
            MarmotAdapter=self.adapter_module.MarmotAdapter,
        )
        with self.assertRaisesRegex(RuntimeError, "not supported"):
            sender_ids._check_contract(old, self.connector_module)
        incomplete = SimpleNamespace(
            PLUGIN_VERSION="0.2.0",
            MarmotAdapter=type("IncompleteAdapter", (), {}),
        )
        with self.assertRaisesRegex(RuntimeError, "expected plugin API"):
            sender_ids._check_contract(incomplete, self.connector_module)


if __name__ == "__main__":
    unittest.main()
