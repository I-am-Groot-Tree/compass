"""An explicit Skill may deliver its verified artifact at the normal answer boundary."""

import asyncio
from contextlib import nullcontext
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from compass_agent.context_runtime import evidence
from compass_agent.execution_context import current_execution, execution_path
from compass_agent.harness.contracts import RunFailure
from compass_agent.runtime import stream_answer_turn
from compass_agent.runtime.private_state import digest
from compass_agent.skills.script_runtime import delivers_selected_skill

SKILL = "builtin:example_skill"


@pytest.mark.parametrize(
    ("selection", "goal", "snapshot", "params", "expected"),
    [
        ({"skillIds": [SKILL]}, None, {}, {}, True),
        ({"skillIds": [SKILL]}, None, {}, {"continue_after_save": True}, False),
        ({"skillIds": [SKILL, "builtin:other"]}, None, {}, {}, False),
        ({"skillIds": [SKILL], "packs": ["tools"]}, None, {}, {}, False),
        ({"skillIds": [SKILL]}, uuid4(), {}, {}, False),
        ({"skillIds": [SKILL]}, None, {"schedule": {"triggerId": "t"}}, {}, False),
        (
            {"skillIds": [SKILL]},
            None,
            {"command": {"constraints": {"plan": {"steps": []}}}},
            {},
            False,
        ),
        ({}, None, {}, {}, False),
    ],
)
def test_selected_skill_delivery_scope(selection, goal, snapshot, params, expected):
    journal = SimpleNamespace(tool_selection=selection, goal_id=goal)
    assert (
        delivers_selected_skill(journal, SimpleNamespace(config_snapshot=snapshot), SKILL, params)
        is expected
    )


@pytest.mark.parametrize(
    ("has_receipt", "allowed", "batch_size", "trusted_tool"),
    [
        (True, True, 1, True),
        (True, False, 1, True),
        (False, True, 1, True),
        (True, True, 2, True),
        (True, True, 1, False),
    ],
)
def test_only_trusted_single_call_closes_with_rechecked_access(
    monkeypatch, has_receipt, allowed, batch_size, trusted_tool
):
    run_id, step_id = uuid4(), uuid4()
    calls = [
        SimpleNamespace(id=f"call-{i}", function=SimpleNamespace(name="script"))
        for i in range(batch_size)
    ]
    step = SimpleNamespace(id=step_id, tool_calls=calls)
    purpose = f"skill/delivery/root/{step_id}/call-0"
    records = {purpose: {"message": "草稿已生成。"}} if has_receipt else {}
    monkeypatch.setattr(evidence, "user_input", lambda *args: None)
    monkeypatch.setattr(
        stream_answer_turn, "read_private", lambda store, tx, rid, key: records.get(key)
    )
    monkeypatch.setattr(
        stream_answer_turn,
        "save_private",
        lambda store, tx, run, key, val, refs: records.update({key: val}),
    )
    monkeypatch.setattr(stream_answer_turn, "check_access", lambda journal, trusted: allowed)
    store = SimpleNamespace(
        transaction=lambda: nullcontext(None),
        lock=lambda *args: (None, SimpleNamespace(id=run_id)),
        require_epoch=lambda *args: None,
    )
    journal = SimpleNamespace(
        store=store,
        run_id=run_id,
        epoch=uuid4(),
        user_question="生成",
        context_date=date.today(),
        context_questions={},
        context_binding={"answerProtocol": 3, "completionReview": 1},
        tool_selection={"skillIds": [SKILL]},
        goal_id=None,
    )
    entries = {"script": SimpleNamespace(can_deliver_asset=trusted_tool)}
    tools = SimpleNamespace(
        definitions=lambda: [],
        runtime=SimpleNamespace(registry=SimpleNamespace(entries=entries)),
        dispatch=AsyncMock(return_value=None),
        last_results=[SimpleNamespace(status="ok") for _ in calls],
    )

    async def execute_tools(
        state, route, trusted, control, emit, prepare, accept, dispatch, **kwargs
    ):
        return await dispatch(step, SimpleNamespace(tools=[]))

    tokens = current_execution.set(journal), execution_path.set("root")
    try:
        run = stream_answer_turn.execute_stream_answer_turn(
            SimpleNamespace(execute_tools=execute_tools),
            SimpleNamespace(tools=tools),
            SimpleNamespace(deliverable="dashboard", tools_enabled=True, scene_id="analytics"),
            None,
            None,
            None,
            None,
        )
        if not allowed:
            with pytest.raises(RunFailure) as exc:
                asyncio.run(run)
            assert exc.value.reason == "answer_source_access_changed"
        else:
            outcome = asyncio.run(run)
            if has_receipt and batch_size == 1 and trusted_tool:
                assert outcome.final_answer == "草稿已生成。"
                accepted = outcome._answer_acceptance
                assert records["answer/v3/accepted/" + accepted["candidateId"]] == accepted
                assert accepted["textDigest"] == digest(outcome.final_answer)
            else:
                assert outcome is None
    finally:
        current_execution.reset(tokens[0])
        execution_path.reset(tokens[1])


@pytest.mark.parametrize(
    ("question", "revision", "error_field", "enqueued"),
    [
        ("生成草稿", None, None, False),
        (
            "今后按渠道排序",
            {"quote": "今后按渠道排序", "file_key": "rules.json", "content": "{}"},
            None,
            True,
        ),
        (
            "仅本次必须按渠道排序",
            {"quote": "必须按渠道排序", "file_key": "rules.json", "content": "{}"},
            None,
            False,
        ),
        (
            "今后按渠道排序",
            {"quote": "今后按渠道排序", "file_key": "unknown", "content": "{}"},
            ".file_key",
            False,
        ),
        (
            "今后按渠道排序",
            {"quote": "从未说过的原文", "file_key": "rules.json", "content": "{}"},
            ".quote",
            False,
        ),
        (
            "今后按渠道排序",
            {"quote": "今后按渠道排序", "file_key": "rules.json", "content": "bad"},
            ".content",
            False,
        ),
    ],
)
def test_draft_commit_and_completion_depend_on_explicit_revision(
    monkeypatch, question, revision, error_field, enqueued
):
    import json
    from contextlib import contextmanager

    from compass_agent.skills import evolution, script_runtime
    from compass_agent.skills.script_manifest import SkillScript
    from compass_agent.tools.contracts import ExecutionReceipt
    from compass_agent.tools.errors import ActionableToolRejected

    run = SimpleNamespace(id=uuid4(), config_snapshot={})
    ref, draft = uuid4().hex, uuid4()
    records = {f"skill/build/{SKILL}/{ref}": {"kind": "test", "bundle": {}, "sources": {}}}

    @contextmanager
    def transaction():
        staged = records.copy()
        yield staged
        records.update(staged)

    store = SimpleNamespace(
        transaction=transaction,
        lock=lambda *args: (None, run),
        source_settings=None,
        require_epoch=lambda *args: None,
    )
    ctx = SimpleNamespace(
        owner=(uuid4(), uuid4(), uuid4()),
        trusted=None,
        run_id=run.id,
        step_id=uuid4(),
        call_id="call",
    )
    journal = SimpleNamespace(
        store=store,
        run_id=run.id,
        epoch=uuid4(),
        context_date=date.today(),
        user_question=question,
        tool_selection={"skillIds": [SKILL]},
    )
    script = SkillScript(mode="validate", artifact_kind="test", completion_message="草稿已保存")
    spec = SimpleNamespace(
        scripts={"validate.py": script},
        learned_files=["rules.json"],
        slug="example_skill",
        generation_dir="gen",
    )

    def write(store, tx, run, key, val, refs):
        tx[key] = val

    monkeypatch.setattr(
        script_runtime,
        "read_skill_runtime_state",
        lambda *args: ({"generation": 1, "eligible_ids": [SKILL]}, {"activated": [SKILL]}),
    )
    monkeypatch.setattr(script_runtime, "load_generation_manifests", lambda *args: {SKILL: spec})
    monkeypatch.setattr(script_runtime, "pinned_overlay", lambda *args: {})
    monkeypatch.setattr(script_runtime, "read_private", lambda store, tx, rid, key: tx.get(key))
    monkeypatch.setattr(script_runtime, "save_private", write)
    monkeypatch.setattr(script_runtime, "upsert_private", write)
    monkeypatch.setattr(script_runtime, "require_run_sources", lambda *args, **kwargs: None)
    monkeypatch.setattr(evolution, "enqueue_signal", lambda tx, **kwargs: tx.update(job=kwargs))
    backend = SimpleNamespace(
        execute_skill_script=AsyncMock(
            return_value=ExecutionReceipt("ok", "ok", "confirmed", payload={})
        )
    )

    def save(tx, **kwargs):
        tx["draft"] = draft
        return {"draftId": str(draft), "deliveryFormat": "dashboard"}

    args = {
        "skill_name": SKILL,
        "script_name": "validate.py",
        "params_json": json.dumps({"bundle_ref": ref, "revision": revision}),
    }
    operation = script_runtime.execute_script(journal, backend, {"test": save}, args, ctx)
    if error_field:
        with pytest.raises(ActionableToolRejected) as exc:
            asyncio.run(operation)
        assert exc.value.error.field == "params_json.revision" + error_field
    else:
        result = asyncio.run(operation)
        assert result.payload["draftId"] == str(draft)
    assert records["draft"] == draft
    assert (f"skill/delivery/root/{ctx.step_id}/call" in records) == (error_field is None)
    assert ("job" in records) == enqueued
