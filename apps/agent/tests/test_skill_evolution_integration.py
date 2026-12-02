"""Exercise production overlay history, source deduplication and tenant boundaries on PG."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from compass_agent.api.skill_overlays import edit_file, list_versions, rollback_file
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    SkillLearnedEdit,
    SkillLearnedRollback,
    TenantScope,
    TrustedContext,
)
from compass_agent.skills.evolution import enqueue_signal, load_active_files, process_next
from compass_agent.skills.evolution_entities import SkillEvolutionJob
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from .context_fixture import install_prompts
from .dashboard_eval.fixtures import saved_run
from .test_database_tools_integration import db
from .test_database_tools_integration import targets as targets

SKILL = "executive_dashboard_and_report"
FILE = "chart_and_narrative_rules.md"


def test_concurrent_corrections_and_scoped_rollback(targets):
    url, _ = targets("skill_evolution")
    db.migrate()
    engine = install_prompts(create_engine(url))
    who = TrustedContext(
        actor_user_id=uuid4(),
        scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
        purpose="plugin_learned_admin",
    )
    other = who.model_copy(
        update={"scope": TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())}
    )
    assert isinstance(who.scope, TenantScope)
    scope = dict(
        tenant_id=who.scope.tenant_id, workspace_id=who.scope.workspace_id, skill_name=SKILL
    )
    signal = dict(
        **scope,
        actor_user_id=who.actor_user_id,
        file_key=FILE,
        signal_source="user_revision",
    )
    first = "趋势图标注数据截止日。"
    with Session(engine) as tx:
        baseline = edit_file(SKILL, SkillLearnedEdit(file_key=FILE, content=first), who, tx)
    rules = [
        "销售额和毛利率分轴展示。",
        "销售额和毛利率分轴展示。",
        "报告末尾列出库存风险。",
        "今天这次汇报先别列华南区",
    ]
    with Session(engine) as tx, tx.begin():
        signal["source_run_id"] = saved_run(tx, who, "running")
        for content in rules:
            enqueue_signal(tx, **signal, content=content)
    assert not process_next(engine)
    from datetime import UTC, datetime

    from compass_agent.runtime.entities import AgentRun

    with Session(engine) as tx, tx.begin():
        for state in ("failed", "canceled"):
            enqueue_signal(
                tx,
                **{**signal, "source_run_id": saved_run(tx, who, state)},
                content="失败运行里的意见。",
            )
        run = tx.get(AgentRun, signal["source_run_id"])
        assert run is not None
        run.status, run.finished_at = "completed", datetime.now(UTC)
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(process_next, [engine] * 5))
    with Session(engine) as tx:
        versions = list_versions(SKILL, who, tx).items
        assert [v.version_no for v in versions] == [3, 2, 1]
        assert {v.is_active for v in versions[1:]} == {False}
        assert set(versions[0].content.splitlines()) == {first, rules[0], rules[2]}
        assert versions[0].source_run_id == signal["source_run_id"]
        assert sorted(tx.scalars(select(SkillEvolutionJob.status))) == [
            "skipped",
            "skipped",
            "skipped",
            "succeeded",
            "succeeded",
        ]
        assert list_versions(SKILL, other, tx).items == []
    with Session(engine) as tx, pytest.raises(ModelError) as denied:
        rollback_file(SKILL, SkillLearnedRollback(version_id=baseline.id), other, tx)
    assert denied.value.status == 404
    with Session(engine) as tx, pytest.raises(ModelError) as denied:
        rollback_file(
            SKILL,
            SkillLearnedRollback(version_id=baseline.id),
            who.model_copy(update={"purpose": "plugin_use"}),
            tx,
        )
    assert denied.value.status == 403
    with Session(engine) as tx:
        restored = rollback_file(
            SKILL, SkillLearnedRollback(version_id=baseline.id, expected_version=3), who, tx
        )
        assert (
            restored.version_no == 4
            and restored.signal_source == "admin_rollback"
            and restored.diff_unified
        )
    with Session(engine) as tx:
        assert load_active_files(tx, **scope, file_keys=[FILE])[FILE]["content"] == first
    engine.dispose()
