"""Three real PostgreSQL dashboard lifecycles, including changed inputs and permissions."""

import runpy
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import unquote, urlsplit, urlunsplit
from uuid import UUID, uuid4

import psycopg
import pytest
from compass_agent.dashboards import reports
from compass_agent.dashboards.service import DashboardAssets, save_draft
from compass_agent.data_connections.connections import DataConnections
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    DashboardPublish,
    DashboardQuery,
    DataConnectionSave,
    TenantScope,
    TrustedContext,
)
from compass_agent.settings import Settings
from cryptography.fernet import Fernet
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from .test_database_tools_integration import db
from .test_database_tools_integration import targets as targets

BUILD = (
    Path(__file__).parents[1]
    / "src/compass_agent/prompts/skills/executive_dashboard_and_report"
    / "scripts/build_dashboard_bundle.py"
)
DAY = date(2026, 11, 27)
SQL = "SELECT stat_date, region, channel, amount, profit::integer AS profit FROM public.daily_sales"


@pytest.mark.parametrize("shape", ["snapshot", "cube", "mixed"])
def test_real_source_recompute_filter_and_publish(targets, shape):
    import os

    runtime, _ = targets("asset_" + shape)
    assert db.migrate(start="empty") == "applied"
    source, _ = targets("source_" + shape)
    parsed = urlsplit(source)
    admin = urlunsplit(urlsplit(os.environ["AGENT_TEST_ADMIN_URL"])._replace(path=parsed.path))
    # An isolated source DB permits revoking or changing its data independently of agent/main.
    with psycopg.connect(db.dsn(admin)) as source_db:
        source_db.execute(
            "CREATE TABLE public.daily_sales(stat_date date,region text,channel text,"
            "amount int,profit text)"
        )
        source_db.execute("GRANT SELECT ON public.daily_sales TO compass_agent_runtime")
        source_db.execute(
            "INSERT INTO public.daily_sales VALUES ('2026-11-26','East','direct',20,2),"
            "('2026-11-27','East','direct',100,10),('2026-11-27','West','store',30,15)"
        )
        if shape == "mixed":
            source_db.execute("CREATE TABLE public.channel_snapshot AS TABLE public.daily_sales")
            source_db.execute("GRANT SELECT ON public.channel_snapshot TO compass_agent_runtime")
        records = source_db.execute(SQL).fetchall()
    source_rows = [[d.isoformat(), *others] for d, *others in records]
    columns = ["stat_date", "region", "channel", "amount", "profit"]
    scope = TenantScope(kind="tenant", tenant_id=uuid4(), workspace_id=uuid4())
    context = TrustedContext(scope=scope, actor_user_id=uuid4(), purpose="dashboard_write")
    run = SimpleNamespace(id=uuid4(), session_id=uuid4())
    engine = create_engine(runtime)
    factory = sessionmaker(engine)
    settings = Settings(
        compass_model_encryption_key=Fernet.generate_key().decode(),
        compass_data_allowed_endpoints=f"{parsed.hostname}:{parsed.port}",
    )
    grant = DataConnections(engine, settings).save_connection(
        scope,
        DataConnectionSave.model_validate(
            {
                "revision": 0,
                "name": "Sales",
                "engine": "postgresql",
                "host": parsed.hostname,
                "port": parsed.port,
                "database_name": parsed.path[1:],
                "role": parsed.username,
                "password": unquote(parsed.password or ""),
                "sslmode": "disable",
            }
        ),
        None,
    )
    store = SimpleNamespace(engine=engine, source_settings=settings)
    service = DashboardAssets(store)
    plan = {
        "kind": "sql_query",
        "sql": SQL,
        "connection_id": str(grant.id),
        "revision": grant.revision,
        "role": parsed.username,
    }
    sources = {"q1": {"query": plan, "witness": {"kind": "transient"}}}
    if shape == "mixed":
        sources["q2"] = {
            "query": {**plan, "sql": SQL.replace("public.daily_sales", "public.channel_snapshot")},
            "witness": {"kind": "transient"},
        }
    bindings = {}
    if shape in ("snapshot", "mixed"):
        bindings["latest"] = {
            "kind": "snapshot_table",
            "date_column": "stat_date",
            "source_query_id": "q2" if shape == "mixed" else "q1",
            "metrics": ["amount", "profit"],
            "dimensions": ["region", "channel"],
        }
    if shape in ("cube", "mixed"):
        bindings["trend"] = {
            "kind": "timeseries_cube",
            "date_column": "stat_date",
            "source_query_id": "q1",
            "metrics": ["amount", "profit"],
            "dimensions": ["region", "channel"],
            "ratios": {"margin": ["profit", "amount"]},
        }
    bundle = runpy.run_path(str(BUILD))["compile_bundle"](
        {
            "params": {
                "title": "经营表现",
                "category": "overview",
                "datasets": bindings,
                "report_markdown": "经营复盘",
            },
            "datasets": {ref: {"rows": source_rows, "columns": columns} for ref in sources},
            "as_of_date": DAY.isoformat(),
        }
    )
    if "latest" in bindings:
        bundle["bindings_json"]["datasets"]["latest"]["snapshot_total_metrics"] = ["amount"]
    if "trend" in bindings:
        bundle["spec_json"]["default_window_days"] = 1
    try:
        with factory.begin() as tx:
            draft = save_draft(
                tx,
                run=run,
                owner=(scope.tenant_id, scope.workspace_id, context.actor_user_id),
                skill_name="executive_dashboard_and_report",
                skill_version="1",
                learned_version_id=None,
                bundle=bundle,
                sources=sources,
            )
        board = UUID(draft["draftId"])
        with factory.begin() as tx:
            command = DashboardPublish(draft_id=board)
            first = service.publish(tx, context, command)
            assert service.publish(tx, context, command)["published_at"] == first["published_at"]
            assert (
                reports.detail(tx, service, context, UUID(draft["reportId"]), "report", None)[
                    "markdown_body"
                ]
                == "经营复盘"
            )
        filter_east = DashboardQuery.model_validate(
            {
                "filters": {"region": "East", "channel": "direct"},
                "date_range": {"start": DAY, "end": DAY},
            }
        )

        def filtered():
            with factory.begin() as tx:
                return service.query(tx, context, board, filter_east)["datasets"]

        def amounts():
            return {key: rows["rows"][0]["amount"] for key, rows in filtered().items()}

        assert amounts() == dict.fromkeys(bindings, 100)
        # Opening the board sees the materialization even after source data has changed.
        with psycopg.connect(db.dsn(admin)) as source_db:
            source_db.execute(
                "UPDATE public.daily_sales SET amount=200,profit=40 "
                "WHERE stat_date=%s AND region='East'",
                (DAY,),
            )
            if shape == "mixed":
                source_db.execute(
                    "UPDATE public.channel_snapshot SET amount=200,profit=40 "
                    "WHERE stat_date=%s AND region='East'",
                    (DAY,),
                )
        assert amounts() == dict.fromkeys(bindings, 100)
        for _ in range(2):
            with factory.begin() as tx:
                result = service.refresh(tx, context, board, DAY, DAY)
                assert result["health"] == "healthy"
            assert amounts() == dict.fromkeys(bindings, 200)
        if "latest" in bindings:
            assert filtered()["latest"]["totals"] == {"amount": 200}
        if "trend" in bindings:
            with factory.begin() as tx:
                default_query = service.query(tx, context, board, DashboardQuery())
                assert default_query["datasets"]["trend"]["totals"]["amount"] == 230
                assert default_query["datasets"]["trend"]["daily_averages"]["amount"] == 230
                detail = service.item(tx, context, service.asset(tx, context, board), detail=True)
                detail_spec = detail["spec_json"]
                assert isinstance(detail_spec, dict)
                assert detail_spec["date_range"] == {
                    "start": DAY.isoformat(),
                    "end": DAY.isoformat(),
                }
                query = service.query(
                    tx,
                    context,
                    board,
                    DashboardQuery.model_validate(
                        {
                            "grain": "total",
                            "date_range": {"start": "2026-11-26", "end": "2026-11-27"},
                        }
                    ),
                )
                assert query["datasets"]["trend"]["daily_averages"]["amount"] == 125
                assert query["datasets"]["trend"]["totals"] == {
                    "amount": 250,
                    "profit": 57,
                    "margin": 57 / 250,
                }
                assert query["filter_options"]["region"] == ["East", "West"]
        if shape == "mixed":
            check_rolling_week(admin, factory, service, context, scope, run, plan)
            check_snapshot_date_in_source_predicate_only(
                factory, service, context, scope, run, plan
            )
        with psycopg.connect(db.dsn(admin)) as source_db:
            source_db.execute("UPDATE public.daily_sales SET profit='invalid' WHERE region='East'")
        with factory.begin() as tx:
            result = service.refresh(tx, context, board, DAY, DAY)
            assert result["health"] == ("partial_failed" if shape == "mixed" else "refresh_failed")
            if shape == "mixed":
                assert result["succeeded"] == ["latest"] and result["failed"] == ["trend"]
        assert amounts() == dict.fromkeys(bindings, 200)
        # The physical role loses access without any change to the Agent connection revision.
        with psycopg.connect(db.dsn(admin)) as source_db:
            source_db.execute("REVOKE SELECT ON public.daily_sales FROM compass_agent_runtime")
        denied = filtered()
        assert denied["trend" if shape != "snapshot" else "latest"]["restricted"]
        if shape == "mixed":
            assert not denied["latest"]["restricted"]
        with factory.begin() as tx:
            from compass_agent.data_connections.entities import DataConnection

            conn = tx.get(DataConnection, grant.id)
            assert conn
            conn.revision += 1
        assert all(item["restricted"] and not item["rows"] for item in filtered().values())
        with factory.begin() as tx, pytest.raises(ModelError):
            reports.detail(tx, service, context, UUID(draft["reportId"]), "report", None)
        other = context.model_copy(
            update={"scope": scope.model_copy(update={"workspace_id": uuid4()})}
        )
        with factory.begin() as tx, pytest.raises(ModelError):
            service.query(tx, other, board, filter_east)
    finally:
        engine.dispose()


def check_rolling_week(admin, factory, service, context, scope, run, plan):
    source_sql = (
        "SELECT region,sum(amount) AS sales FROM public.channel_snapshot "
        "WHERE stat_date >= DATE '2026-11-27' - INTERVAL '6 days' "
        "AND channel='direct' GROUP BY region"
    )
    with psycopg.connect(db.dsn(admin)) as conn:
        conn.execute(
            "INSERT INTO public.channel_snapshot VALUES ('2026-11-21','East','direct',500,'20')"
        )
        initial = conn.execute(source_sql).fetchall()
    assert initial == [("East", 720)]
    bundle = runpy.run_path(str(BUILD))["compile_bundle"](
        {
            "params": {
                "title": "最近七天渠道",
                "datasets": {
                    "week": {
                        "source_query_id": "weekly",
                        "kind": "snapshot_table",
                        "metrics": ["sales"],
                        "dimensions": ["region"],
                    }
                },
            },
            "datasets": {"weekly": {"rows": initial, "columns": ["region", "sales"]}},
            "as_of_date": DAY.isoformat(),
        }
    )
    with factory.begin() as tx:
        draft = save_draft(
            tx,
            run=run,
            owner=(scope.tenant_id, scope.workspace_id, context.actor_user_id),
            skill_name="executive_dashboard_and_report",
            skill_version="1",
            learned_version_id=None,
            bundle=bundle,
            sources={
                "weekly": {"query": {**plan, "sql": source_sql}, "witness": {"kind": "transient"}}
            },
        )
        board = UUID(draft["draftId"])
        service.publish(tx, context, DashboardPublish(draft_id=board))
    with psycopg.connect(db.dsn(admin)) as conn:
        conn.execute(
            "INSERT INTO public.channel_snapshot VALUES "
            "('2026-11-28','East','direct',300,'10'),('2026-11-29','East','direct',999,'10')"
        )
    target = date(2026, 11, 28)
    with factory.begin() as tx:
        assert service.refresh(tx, context, board, target, target)["health"] == "healthy"
        filtered = service.query(tx, context, board, DashboardQuery(filters={"region": "East"}))
        assert filtered["datasets"]["week"]["rows"] == [{"region": "East", "sales": 520}]


def check_snapshot_date_in_source_predicate_only(factory, service, context, scope, run, plan):
    source_sql = (
        "SELECT region,channel,amount FROM public.channel_snapshot "
        "WHERE stat_date = '2026-11-27' ORDER BY region, channel, amount DESC"
    )
    bundle = {
        "title": "按业务日查询库存",
        "spec_json": {
            "cards": [{"type": "ranking_table", "card_id": "stock", "dataset_id": "stock"}]
        },
        "bindings_json": {
            "datasets": {
                "stock": {
                    "kind": "snapshot_table",
                    "date_column": "stat_date",
                    "source_query_id": "closing",
                    "metrics": ["amount"],
                    "dimensions": ["region", "channel"],
                    "snapshot_total_metrics": ["amount"],
                }
            }
        },
    }
    with factory.begin() as tx:
        draft = save_draft(
            tx,
            run=run,
            owner=(scope.tenant_id, scope.workspace_id, context.actor_user_id),
            skill_name="executive_dashboard_and_report",
            skill_version="1",
            learned_version_id=None,
            bundle=bundle,
            sources={
                "closing": {"query": {**plan, "sql": source_sql}, "witness": {"kind": "transient"}}
            },
        )
        board = UUID(draft["draftId"])
        service.publish(tx, context, DashboardPublish(draft_id=board))
        target = date(2026, 11, 28)
        result = service.refresh(tx, context, board, target, target)
        assert result["health"] == "healthy" and result["succeeded"] == ["stock"]
        snapshot = service.query(tx, context, board, DashboardQuery())["datasets"]["stock"]
        assert snapshot["rows"] == [{"region": "East", "channel": "direct", "amount": 300}]
        assert snapshot["totals"] == {"amount": 300}
