"""Regression cases for artifact grounding and one-time source access."""

import json
from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import pytest
from compass_agent.context_runtime.delivery import accepted_views, complete_delivery
from compass_agent.context_runtime.source_access import allows
from compass_agent.schemas import TenantScope


def deliver(task, summary, *, columns=("amount",)):
    observation = {"resultId": "source", "columns": columns, "rows": [[120], [80]]}
    step = SimpleNamespace(
        id=uuid4(),
        tool_calls=[SimpleNamespace(function=SimpleNamespace(name="database_query"))],
        tool_results=[SimpleNamespace(status="ok", observation_json=json.dumps(observation))],
    )
    draft = {
        "title": "分区比较",
        "scope": "获准区域",
        "body": summary,
        "summary": summary,
        "views": [{"kind": "table", "title": "销售额", "factRef": "source", "columns": ["amount"]}],
    }
    return complete_delivery(
        task,
        json.dumps(draft),
        SimpleNamespace(steps=[step]),
        step,
        SimpleNamespace(context_date=date(2026, 11, 19)),
    )


def test_structured_claims_and_fact_references_use_accepted_observations():
    assert "200 元" in deliver("business_report", "两区共 200 元。").final_answer
    with pytest.raises(ValueError, match="measurement"):
        deliver("business_report", "两区共 300 元。")
    with pytest.raises(ValueError, match="columns"):
        deliver("dashboard", "区域对比", columns=("changed",))
    file = deliver("data_analysis", "两区共 200 元。")._delivery
    assert file.data.decode("utf-8-sig").splitlines() == ["销售额", "amount", "120", "80"]


def test_formal_report_retains_verified_rows_period_and_effective_scope():
    record = {
        "metric": {"asset_id": "ship", "name": "交付件数", "version": 2},
        "resultId": "receipt",
        "columns": ["group_key", "value", "status"],
        "rows": [["north|west", 42, "OK"]],
        "unit": "piece",
        "as_of": "2026-04-01T00:00:00Z",
        "time_range": [{"start": "2026-03-01", "end": "2026-03-08", "group_by": "area"}],
        "data_scope": {"tenant_id": 7, "all_regions": False, "region_ids": [3]},
    }
    step = SimpleNamespace(
        id=uuid4(),
        tool_calls=[SimpleNamespace(function=SimpleNamespace(name="query_metric"))],
        tool_results=[SimpleNamespace(status="ok", observation_json=json.dumps(record))],
    )
    draft = {
        "title": "交付",
        "scope": "地区",
        "body": "截至本期",
        "summary": "本期交付 42 件。",
        "views": [
            {
                "kind": "table",
                "title": "分区交付",
                "factRef": "receipt",
                "columns": ["group_key", "value"],
            }
        ],
    }

    def complete():
        return complete_delivery(
            "business_report",
            json.dumps(draft),
            SimpleNamespace(steps=[step]),
            step,
            SimpleNamespace(),
        )

    done = complete()
    assert "2026-03-08" in done.final_answer and "租户 7 地区 3" in done.final_answer
    assert "north\\|west | 42" in done._delivery.data.decode()
    second = {**record, "resultId": "second", "rows": [["south", 19, "OK"]]}
    step.tool_calls.append(SimpleNamespace(function=SimpleNamespace(name="query_metric")))
    step.tool_results.append(SimpleNamespace(status="ok", observation_json=json.dumps(second)))
    draft["summary"] = "图中地区为 42 件，另一个授权地区为 19 件。"
    assert "19 件" in complete().final_answer
    draft.update(views=[], summary="本期交付 41 件。")
    with pytest.raises(ValueError, match="measurement"):
        complete()


def test_view_choices_only_reference_accepted_queries_and_unique_columns():
    state = SimpleNamespace(steps=[])
    assert accepted_views(state) == []
    for name, status, record in [
        ("database_query", "ok", {"resultId": "one", "columns": ["amount", "x", "x"]}),
        ("database_query", "ok", {"resultId": "two", "columns": ["orders", "region"]}),
        ("database_query", "ok", {"resultId": "ambiguous", "columns": ["x", "x"]}),
        ("database_query", "error", {"resultId": "rejected", "columns": ["amount"]}),
        ("database_query", "ok", {"columns": ["amount"]}),
        ("python_analysis", "ok", {"resultId": "other_tool", "columns": ["amount"]}),
    ]:
        state.steps.append(
            SimpleNamespace(
                tool_calls=[SimpleNamespace(function=SimpleNamespace(name=name))],
                tool_results=[SimpleNamespace(status=status, observation_json=json.dumps(record))],
            )
        )
    assert accepted_views(state) == [
        {"factRef": "one", "columns": ["amount"]},
        {"factRef": "two", "columns": ["orders", "region"]},
    ]


def test_transient_reads_end_with_live_connection_or_execution_ownership():
    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    context = SimpleNamespace(scope=scope)
    epoch = uuid4()
    refs = [{"kind": "transient", "epoch": str(epoch), "capturedAt": "2026-11-19T01:01:00+00:00"}]
    assert allows(None, context, refs, epoch=epoch)
    assert allows(None, context, refs, live_since="2026-11-19T01:00:00+00:00")
    assert not allows(None, context, refs, epoch=uuid4())
    assert not allows(None, context, refs, live_since="2026-11-19T01:02:00+00:00")
    assert not allows(None, context, refs)


@pytest.mark.parametrize("task", ["business_report", "data_analysis"])
def test_report_after_failed_repair_only_lists_complete_authorized_formal_results(task):
    requested = [
        {"asset_id": "shipped", "name": "出库数"},
        {"asset_id": "signed", "name": "签收数"},
    ]
    window = [{"start": "2026-01-01", "end": "2026-02-01", "group_by": "zone"}]
    observations = [
        {
            "resultId": m["asset_id"],
            "metric": m,
            "columns": ["group_key", "value", "status"],
            "rows": [["west", str(v), "OK"]],
            "unit": "piece",
            "time_range": window,
            "as_of": "2026-03-01T00:00Z",
            "binding_hash": "b",
            "source_scope_hash": "s",
            "manifest_hash": "r",
        }
        for m, v in zip(requested, [32, 29], strict=True)
    ]
    step = SimpleNamespace(id=uuid4(), tool_calls=[], tool_results=[])
    journal = SimpleNamespace(registry_initial_context={"requested_metrics": requested})
    draft = {
        "title": "履约数",
        "scope": "授权地区",
        "summary": "发出 750 件。",
        "body": "错误推算占 26.21%。",
        "views": [],
    }

    def deliver_formal(raw, *, retry):
        step.tool_calls = [
            SimpleNamespace(function=SimpleNamespace(name="query_metric")) for _ in observations
        ]
        step.tool_results = [
            SimpleNamespace(status="ok", observation_json=json.dumps(r)) for r in observations
        ]
        return complete_delivery(
            task,
            json.dumps(raw) if raw is not None else None,
            SimpleNamespace(steps=[step]),
            step,
            journal,
            allow_verified_report=retry,
        )

    for malformed in [draft, {**draft, "summary": ""}, None]:
        with pytest.raises(ValueError):
            deliver_formal(malformed, retry=False)
        recovered = deliver_formal(malformed, retry=True)
        report = recovered._delivery.data.decode("utf-8-sig")
        sep = " | " if task == "business_report" else ","
        assert "未通过校验" in recovered.final_answer and sep.join(["west", "32", "OK"]) in report
        assert sep.join(["west", "29", "OK"]) in report
        assert "26.21%" not in report and "750" not in report
    observations.pop()
    with pytest.raises(ValueError):
        deliver_formal(draft, retry=True)


def test_watermark_star_captures_all_columns_under_the_exact_retail_policy():
    import asyncio
    from unittest.mock import AsyncMock

    from compass_agent.data_connections.legacy import LegacyScopeCheck
    from compass_agent.data_connections.retail_access_refs import retail_projection
    from psycopg import adapters

    columns = ["tenant_id", "status", "latest_event_at"]
    cursor = SimpleNamespace(
        connection=None,
        adapters=adapters,
        execute=AsyncMock(),
        fetchall=AsyncMock(return_value=[(c,) for c in columns]),
        fetchone=AsyncMock(return_value=(True,)),
    )
    binding = SimpleNamespace(scope_check=LegacyScopeCheck(101, "reader"))

    def project(statement):
        return asyncio.run(retail_projection(cursor, binding, statement))

    for select in ["*", "w.*"]:
        result = project(f"SELECT {select} FROM ops.source_watermark AS w ORDER BY 1")
        assert result and result[1] == {"ops.source_watermark": sorted(columns)}
    assert project("SELECT row_to_json(w.*) FROM ops.source_watermark w") is None
    assert project("SELECT * FROM ops.other") is None
    cursor.fetchone.return_value = (False,)
    assert project("SELECT * FROM ops.source_watermark") is None


def test_managed_clarification_does_not_query_before_the_user_answers():
    from compass_agent.runtime.service import route_supports_tools

    route = SimpleNamespace(
        features=SimpleNamespace(response_mode="clarify"),
        deliverable="existing",
        provider=SimpleNamespace(
            capabilities=SimpleNamespace(tools=SimpleNamespace(state="supported"))
        ),
    )
    journal = SimpleNamespace(context_binding={"generation": 1})
    assert not route_supports_tools(route, journal)
    route.features.response_mode = "answer"
    assert route_supports_tools(route, journal)


@pytest.mark.parametrize(
    ("kinds", "expected"),
    [
        (["retail", "metadata"], "database_access_denied"),
        (["semantic_result"], "metric_access_denied"),
        (["document"], "document_access_denied"),
        (["transient"], "source_result_expired"),
        (["metadata", "transient"], None),
    ],
)
def test_source_denial_exposes_only_known_resource_category(kinds, expected):
    from compass_agent.context_runtime.source_access import source_denial

    error = source_denial([{"kind": kind, "name": "private_table"} for kind in kinds])
    assert (error.status, error.code, error.reason_code) == (403, "source_access_denied", expected)


def test_retail_projection_certifies_cte_multi_join_and_asset_period_status():
    import asyncio
    from unittest.mock import AsyncMock

    from compass_agent.data_connections.legacy import LegacyScopeCheck
    from compass_agent.data_connections.retail_access_refs import retail_projection
    from psycopg import adapters

    table_cols = {
        "core.revenue_entry": ["tenant_id", "region_id", "order_unit_id", "amount_cent"],
        "core.order_unit": ["tenant_id", "region_id", "order_unit_id", "sku_id"],
        "core.sku": ["tenant_id", "sku_id", "spu_id"],
        "core.spu": ["tenant_id", "spu_id", "category_id"],
        "core.category": ["tenant_id", "category_id", "category_name"],
        "ops.asset_period_status": ["tenant_id", "asset_id", "period_start", "status"],
    }
    last_table = ["ops.asset_period_status"]

    async def fake_execute(sql_text, params=()):
        if "pg_attribute" in sql_text and params:
            last_table[0] = params[0]

    async def fake_fetchall():
        return [(c,) for c in table_cols[last_table[0]]]

    cursor = SimpleNamespace(
        connection=None,
        adapters=adapters,
        execute=fake_execute,
        fetchall=fake_fetchall,
        fetchone=AsyncMock(return_value=(True,)),
    )
    binding = SimpleNamespace(scope_check=LegacyScopeCheck(101, "reader"))
    cte_sql = """
    WITH rev AS (
        SELECT r.tenant_id, cat.category_name, sum(r.amount_cent) AS rev_cent
        FROM core.revenue_entry r
        JOIN core.order_unit u ON u.tenant_id = r.tenant_id AND u.order_unit_id = r.order_unit_id
        JOIN core.sku sk ON sk.tenant_id = u.tenant_id AND sk.sku_id = u.sku_id
        JOIN core.spu sp ON sp.tenant_id = sk.tenant_id AND sp.spu_id = sk.spu_id
        JOIN core.category cat ON cat.tenant_id = sp.tenant_id AND cat.category_id = sp.category_id
        GROUP BY 1, 2
    )
    SELECT category_name, rev_cent FROM rev ORDER BY 1
    """
    projected = asyncio.run(retail_projection(cursor, binding, cte_sql))
    assert projected is not None
    assert set(projected[1]) == {
        "core.revenue_entry",
        "core.order_unit",
        "core.sku",
        "core.spu",
        "core.category",
    }

    asset_proj = asyncio.run(
        retail_projection(cursor, binding, "SELECT * FROM ops.asset_period_status")
    )
    assert asset_proj is not None
    assert "ops.asset_period_status" in asset_proj[1]


def test_require_run_sources_deduplicates_during_rebuild_and_rechecks_live(monkeypatch):
    from contextlib import contextmanager
    from uuid import uuid4

    from compass_agent.context_runtime import source_access
    from compass_agent.schemas import TenantScope, TrustedContext

    calls = []
    run_id = uuid4()
    ctx = TrustedContext(
        actor_user_id=uuid4(),
        scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
        purpose="chat",
    )

    @contextmanager
    def fake_session(_engine):
        yield object()

    monkeypatch.setattr(source_access, "Session", fake_session)
    monkeypatch.setattr(
        source_access,
        "assistant_message",
        lambda _tx, _rid: SimpleNamespace(source_refs=[{"kind": "retail", "table": "core.sku"}]),
    )

    def fake_allows(_store, _ctx, refs, *, epoch=None, raise_unavailable=False):
        calls.append((len(refs), epoch, raise_unavailable))
        return True

    monkeypatch.setattr(source_access, "allows", fake_allows)
    store = SimpleNamespace(engine=object())
    journal = SimpleNamespace(
        run_id=run_id,
        rebuilding=True,
        rebuilt_run_source_digest=None,
    )
    source_access.require_run_sources(store, run_id, ctx, journal=journal)
    source_access.require_run_sources(store, run_id, ctx, journal=journal)
    assert len(calls) == 1
    journal.rebuilding = False
    source_access.require_run_sources(store, run_id, ctx, journal=journal)
    assert len(calls) == 2


def test_semantic_verify_open_raises_503_on_database_timeout(monkeypatch):
    import asyncio
    from contextlib import contextmanager
    from uuid import uuid4

    from compass_agent.models.errors import ModelError
    from compass_agent.schemas import TenantScope, TrustedContext
    from compass_agent.semantic import service as semantic_service
    from compass_agent.tools.builtin import database_query as db_query_mod

    run_id, session_id, offer_id, actor_id, conn_id = (uuid4() for _ in range(5))
    ctx = TrustedContext(
        actor_user_id=actor_id,
        scope=TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4()),
        purpose="chat",
    )
    offer_row = SimpleNamespace(
        kind="open",
        run_id=run_id,
        session_id=session_id,
        owner_id=actor_id,
        private_payload="enc",
    )

    @contextmanager
    def fake_tx():
        yield SimpleNamespace(get=lambda _cls, _oid: offer_row)

    store = SimpleNamespace(
        engine=object(),
        source_settings=object(),
        read_run=lambda _rid, _ctx: SimpleNamespace(id=run_id, session_id=session_id),
        transaction=fake_tx,
        private=SimpleNamespace(
            open=lambda _rid, _kind, _payload: {
                "connection": str(conn_id),
                "revision": 1,
                "query": {"sql": "SELECT 1"},
            }
        ),
    )
    monkeypatch.setattr(
        semantic_service,
        "DataConnections",
        lambda _eng, _cfg: SimpleNamespace(
            bindings_for_run=lambda _scope: [
                SimpleNamespace(connection_id=conn_id, workspace_id=None, revision=1)
            ]
        ),
    )

    async def fake_live(*_args, **_kwargs):
        return "database_query_timeout"

    monkeypatch.setattr(db_query_mod, "query_database_live", fake_live)
    ref = {"run": str(run_id), "offer": str(offer_id)}
    with pytest.raises(ModelError) as exc_info:
        asyncio.run(semantic_service.verify_open(store, ctx, ref))
    assert (exc_info.value.status, exc_info.value.code) == (
        503,
        "source_authorization_unavailable",
    )
