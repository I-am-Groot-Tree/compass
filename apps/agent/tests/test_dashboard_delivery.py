"""Keep delivery formats, target timezone and editable schedule modes stable."""

import asyncio
from contextlib import nullcontext
from datetime import UTC, date, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from compass_agent.execution_context import current_execution, execution_path
from compass_agent.scheduler.asset_targets import report_sources, target_for
from compass_agent.schemas import SchedulePatch
from compass_agent.tools.builtin.final_answer import complete
from compass_agent.tools.errors import ActionableToolRejected


def test_refresh_uses_trigger_timezone_and_agentic_reports_use_scoped_sources():
    asset = uuid4()
    payload = {"targetAssetId": str(asset), "scheduleTimezone": "Asia/Shanghai"}
    trigger = SimpleNamespace(scheduled_at=datetime(2026, 12, 1, 16, 5, tzinfo=UTC))
    plan = SimpleNamespace(timezone="UTC")
    target = target_for(payload, trigger, plan)
    assert target and target.day == date(2026, 12, 1) and target.asset_id == asset
    assert target_for({**payload, "refreshMode": "agentic_report"}, trigger, plan) is None
    table = {"source": {"query": {"kind": "sql_query", "sql": "SELECT gmv FROM retail.sales"}}}
    assert report_sources(
        SimpleNamespace(bindings_json={"datasets": {"a": table, "b": table}})
    ) == ["retail.sales"]
    patch = SchedulePatch.model_validate({"targetAssetId": None, "refreshMode": "data_only"})
    assert patch.model_fields_set == {"target_asset_id", "refresh_mode"}


def test_saved_dashboard_answers_without_a_duplicate_attachment(monkeypatch):
    from compass_agent.context_runtime import source_access
    from compass_agent.skills import completion

    async def guarded(journal, context):
        pass

    monkeypatch.setattr(completion, "guard_final_answer_skill_completion", guarded)
    saved = {}
    store = SimpleNamespace(transaction=lambda: nullcontext(None))
    monkeypatch.setattr(source_access, "read_private", lambda _s, _t, _r, key: saved.get(key))
    evidence = {"q": {"kind": "query", "record": {}, "sourceRefs": [{"kind": "transient"}]}}
    journal = SimpleNamespace(
        store=store, context_binding={"answerProtocol": 3}, answer_evidence={"root": evidence}
    )
    scope_token = current_execution.set(journal)
    path_token = execution_path.set("root/model:7")
    args = {"mode": "evidence", "artifactFormat": "dashboard"}
    context = SimpleNamespace(run_id=uuid4())
    try:
        with pytest.raises(ActionableToolRejected) as error:
            asyncio.run(complete(args, context))
        assert error.value.error.code == "artifact_source_transient"
        saved["skill/fulfilled/root/dashboard"] = {"draftId": str(uuid4())}
        done = asyncio.run(complete(args, context))
        assert done.payload == {"status": "ready", "mode": "evidence"}
        with pytest.raises(ActionableToolRejected):
            asyncio.run(complete({**args, "artifactFormat": "csv"}, context))
    finally:
        current_execution.reset(scope_token)
        execution_path.reset(path_token)
