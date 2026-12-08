"""Public replay algebra, native Redis cursors and private state trust boundaries."""

import asyncio
import logging
from copy import deepcopy
from types import SimpleNamespace
from uuid import uuid4

import pytest
from compass_agent.api.sessions import frame_cursor
from compass_agent.models.errors import ModelError
from compass_agent.runtime.private_state import PrivateState
from compass_agent.runtime.public_projection import stream_position
from compass_agent.runtime.redis_stream import OutboxPublisher, complete_prefix
from cryptography.fernet import Fernet


def test_native_cursor_uses_integer_pairs_without_float_precision_loss():
    assert stream_position("18446744073709551615-2") > stream_position("9999999999999999999-12")
    for invalid in ["01-0", "1", "-1-0", "1.2-0", "18446744073709551616-0"]:
        with pytest.raises(ModelError):
            stream_position(invalid)


def test_frame_id_cursor_accepts_only_frames_of_the_requested_run():
    run_id = uuid4()
    assert frame_cursor(f"{run_id}:17-2", run_id) == "17-2"
    assert frame_cursor(f"{str(run_id).upper()}:17-2", run_id) == "17-2"
    for invalid in [f"{uuid4()}:17-2", "17-2", f"{run_id}", "not-a-run:17-2"]:
        with pytest.raises(ModelError, match="cursor_invalid"):
            frame_cursor(invalid, run_id)


def test_private_state_binds_run_purpose_key_and_version():
    key, run_id = Fernet.generate_key().decode(), uuid4()
    private = PrivateState(key)
    encrypted = private.seal(run_id, "checkpoint", {"history": "private sentinel"})
    assert b"private sentinel" not in encrypted
    assert private.open(run_id, "checkpoint", encrypted) == {"history": "private sentinel"}
    for reader, run, purpose in [
        (private, uuid4(), "checkpoint"),
        (private, run_id, "output"),
        (PrivateState(Fernet.generate_key().decode()), run_id, "checkpoint"),
    ]:
        with pytest.raises(ModelError):
            reader.open(run, purpose, encrypted)


def test_partial_outbox_batch_remains_invisible_until_final_entry():
    first = {"outboxId": "batch", "batchIndex": 0, "batchSize": 2}
    last = {**first, "batchIndex": 1}
    assert complete_prefix([("1-0", first)]) == []
    assert complete_prefix([("1-0", first), ("1-1", last)]) == [("1-0", first), ("1-1", last)]
    with pytest.raises(ModelError):
        complete_prefix([("1-0", last)])


def test_public_message_revisions_reject_gaps_and_conflicting_repeat():
    from compass_agent.runtime.public_projection import reduce_packet as reduce

    def reduce_packet(view, messages, packet):
        reduce(
            view,
            messages,
            {
                "packetId": "packet",
                "runId": str(uuid4()),
                "requestId": str(uuid4()),
                "occurredAt": "2026-11-12T00:00:00Z",
                "seq": None,
                **packet,
            },
        )

    view, messages = {"run": {}, "objects": {}}, {}
    identifier = str(uuid4())
    message = {
        "messageId": identifier,
        "ordinal": 2,
        "role": "assistant",
        "revision": 1,
        "status": "streaming",
        "content": {"text": "", "artifactIds": []},
    }
    packet = {"event": {"type": "message.upsert", "payload": message}}
    reduce_packet(view, messages, packet)
    reduce_packet(view, messages, deepcopy(packet))
    reduce_packet(
        view,
        messages,
        {
            "event": {
                "type": "message.delta",
                "payload": {"messageId": identifier, "revision": 2, "text": "已保存"},
            }
        },
    )
    assert messages[identifier]["content"]["text"] == "已保存"
    with pytest.raises(ModelError):
        reduce_packet(
            view,
            messages,
            {
                "event": {
                    "type": "message.delta",
                    "payload": {"messageId": identifier, "revision": 4, "text": "跳步"},
                }
            },
        )


def test_delivery_failures_are_reported_once_and_make_the_tick_fail(caplog):
    publisher = OutboxPublisher(SimpleNamespace(distributed=True), None)
    full, other = uuid4(), uuid4()

    async def scenario():
        caplog.set_level(logging.WARNING, "compass_agent.runtime.redis_stream")
        for _ in range(2):
            with pytest.raises(ModelError, match="runtime_unavailable"):
                publisher.observe([full, other], [ModelError("runtime_unavailable", 503), None])
        assert publisher.delivery_failures == 2
        failed = [r.message for r in caplog.records if "delivery_failed" in r.message]
        assert failed == [
            f"runtime.delivery_failed runs=1 first_run_id={full} reason=runtime_unavailable"
        ]
        publisher.observe([other], [ModelError("stream_data_lost", 503)])
        assert publisher.failing_since is None and publisher.delivery_failures == 0
        messages = [r.message for r in caplog.records]
        assert any(m.startswith("runtime.delivery_recovered failed_attempts=2") for m in messages)
        assert f"runtime.delivery_run_failed run_id={other} reason=stream_data_lost" in messages

    asyncio.run(scenario())
