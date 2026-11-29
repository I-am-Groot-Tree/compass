"""Lesson 28 real PostgreSQL 17 0022 migration matrix, API isolation & checkpoint recovery."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import socket
import subprocess
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from urllib.parse import unquote
from uuid import UUID, uuid4

import psycopg
import pytest
import uvicorn
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from compass_agent.api import plugins as plugins_api
from compass_agent.context_ops.analytics import Analytics
from compass_agent.context_ops.entities import ContextDecisionSummary
from compass_agent.context_runtime import tool_assembly
from compass_agent.database import Base
from compass_agent.execution_context import execution_path
from compass_agent.models.errors import ModelError
from compass_agent.models.secrets import SecretStore
from compass_agent.plugins.catalog_service import PluginCatalogService
from compass_agent.plugins.entities import PluginCatalogItem
from compass_agent.plugins.presets import sync_builtin_presets
from compass_agent.runtime.entities import AgentRun
from compass_agent.schemas import (
    ChatMessage,
    ContextOpsFilter,
    GenerateInput,
    PluginCatalogCreate,
    PluginCatalogReviewInput,
    PluginCatalogSubmitInput,
    PluginCheckInput,
    PluginConnectionDeleteInput,
    PluginConnectionPatchInput,
    PluginConnectionProbeInput,
    PluginConnectionSaveInput,
    PluginDisableInput,
    SessionSubmit,
    TenantScope,
    TrustedContext,
)
from compass_agent.settings import Settings
from compass_agent.tools.builtin.tool_search import ToolSearchInput
from compass_agent.tools.mcp.client import EndpointPolicy
from compass_agent.tools.mcp.repository import McpRepository
from cryptography.fernet import Fernet
from psycopg import errors as pg_errors
from psycopg.conninfo import conninfo_to_dict
from pydantic import SecretStr
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from .context_fixture import install_prompts
from .test_agent_run import PROVIDER_ID
from .test_database_tools_integration import db, schema
from .test_database_tools_integration import targets as targets
from .test_goal_runtime_integration import claim, create_store
from .test_tool_dispatcher import context as tool_exec_ctx
from .test_tool_search import _mcp_tool, _static_entries

SHOWCASE_PATH = (
    Path(__file__).resolve().parents[3]
    / "examples/showcases/lesson-28-mcp-plugins/mock_internal_mcp_server.py"
)
_SPEC = importlib.util.spec_from_file_location("lesson28_mock_mcp_pg", SHOWCASE_PATH)
assert _SPEC is not None and _SPEC.loader is not None
mock_mcp = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(mock_mcp)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@asynccontextmanager
async def live_mcp_server(*, require_token: str | None = None, scale_demo: bool = False):
    app = mock_mcp.create_http_app(scale_demo=scale_demo, require_token=require_token)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="on"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        async with asyncio.timeout(5):
            while not server.started:
                if task.done():
                    task.result()
                await asyncio.sleep(0.01)
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await task
        sock.close()


def _pg_env_and_args(dsn_url: str) -> tuple[dict[str, str], list[str]]:
    info = conninfo_to_dict(db.dsn(dsn_url))
    env = {"PGPASSWORD": str(info.get("password", ""))}
    args = [
        "-h",
        str(info["host"]),
        "-p",
        str(info["port"]),
        "-U",
        unquote(str(info["user"])),
        "-d",
        str(info["dbname"]),
    ]
    return env, args


def test_0021_to_0022_six_item_postgres_migration_matrix(targets, tmp_path):
    # Item 5: Delivered SQL zero-drift check
    db.write_sql(check=True)

    # Item 1: Empty DB native Alembic vs bootstrap.sql equivalence + zero metadata drift
    _, native_mig = targets("0022_empty_native")
    assert db.migrate() == "applied"
    assert db.migrate() == "already_applied"  # Item 3a: idempotency

    _, sql_mig = targets("0022_empty_sql")
    assert db.migrate(mode="sql", start="empty") == "applied"
    assert schema(native_mig) == schema(sql_mig)

    eng = create_engine(native_mig.replace("postgresql://", "postgresql+psycopg://"))
    try:
        with eng.connect() as conn:
            diffs = compare_metadata(MigrationContext.configure(conn), Base.metadata)
            assert diffs == []
    finally:
        eng.dispose()

    # Item 3b: Wrong-start SQL upgrade is rejected on an empty DB
    targets("0022_wrong_start")
    with pytest.raises(db.DatabaseError, match="starting"):
        db.migrate(mode="sql", start="0001")

    # Item 2: Upgrade from 0021 preserving encrypted mcp_connection & backfilling defaults
    key = Fernet.generate_key().decode()
    secrets = SecretStore(key)
    tenant_id, workspace_id, user_id = uuid4(), uuid4(), uuid4()
    conn_id = uuid4()
    ciphertext = secrets.seal(
        McpRepository.purpose((tenant_id, workspace_id, user_id), conn_id),
        {"token": "legacy-0021-secret"},
    )

    for mode in ("native", "sql"):
        up_run, up_mig = targets(f"0021_to_0022_{mode}")
        assert db.migrate(target="0021") == "applied"
        with psycopg.connect(db.dsn(up_mig), autocommit=True) as pg_conn:
            pg_conn.execute(
                """
                INSERT INTO agent_runtime_control (key, policy_sha256)
                VALUES ('execution', 'stale_digest_from_0021')
                ON CONFLICT (key) DO UPDATE SET policy_sha256 = 'stale_digest_from_0021'
                """
            )
            pg_conn.execute(
                """
                INSERT INTO mcp_connection (
                    id, tenant_id, workspace_id, actor_user_id, revision, name,
                    transport, auth_type, endpoint, token_ciphertext,
                    enabled, required, max_inflight, tools
                ) VALUES (
                    %s, %s, %s, %s, 1, '历史内网连接',
                    'streamable_http', 'bearer', 'https://legacy.example.com/mcp', %s,
                    TRUE, FALSE, 1, %s::jsonb
                )
                """,
                (
                    conn_id,
                    tenant_id,
                    workspace_id,
                    user_id,
                    ciphertext,
                    json.dumps({"selected_tools": "all", "tool_policies": []}),
                ),
            )
        if mode == "native":
            assert db.migrate(mode="native", start="0021") == "applied"
        else:
            assert db.migrate(mode="sql", start="0021") == "applied"

        with psycopg.connect(db.dsn(up_run)) as rt_conn:
            row = rt_conn.execute(
                "SELECT source, loading_mode, check_status, catalog_item_id, token_ciphertext "
                "FROM mcp_connection WHERE id = %s",
                (conn_id,),
            ).fetchone()
            assert row is not None
            assert row == ("custom", "auto", "passed", None, ciphertext)
            decrypted = secrets.open(
                str(row[4]), McpRepository.purpose((tenant_id, workspace_id, user_id), conn_id)
            )
            assert decrypted["token"] == "legacy-0021-secret"

            policy_row = rt_conn.execute(
                "SELECT policy_sha256 FROM agent_runtime_control WHERE key = 'execution'"
            ).fetchone()
            assert policy_row == (None,)

            # Item 4: Runtime least privilege - SELECT/INSERT/UPDATE allowed, DELETE denied!
            cat_id = uuid4()
            rt_conn.execute(
                """
                INSERT INTO plugin_catalog_item (
                    id, slug, asset_type, source, visibility, owner_tenant_id,
                    name, summary, endpoint, auth_type, status,
                    discovered_tools_json, revision, created_at, updated_at
                ) VALUES (
                    %s, 'rt_priv_probe', 'mcp_remote', 'submitted', 'tenant_private', %s,
                    '权限测试插件', '验证运行时最小权限边界',
                    'https://ok.example.com/mcp', 'none', 'draft',
                    '[]'::jsonb, 1, now(), now()
                )
                """,
                (cat_id, tenant_id),
            )
            rt_conn.commit()
            with pytest.raises(pg_errors.InsufficientPrivilege):
                rt_conn.execute("DELETE FROM plugin_catalog_item WHERE id = %s", (cat_id,))
            rt_conn.rollback()

        if mode == "native":
            # Item 6: pg_dump + pg_restore round-trip verification
            dump_file = tmp_path / "agent_0022.dump"
            env_dump, args_dump = _pg_env_and_args(up_mig)
            subprocess.run(
                ["pg_dump", "-Fc", "--no-owner", "--no-acl", "-f", str(dump_file), *args_dump],
                env={**os.environ, **env_dump},
                check=True,
                capture_output=True,
            )
            _, restored_mig = targets("0022_restored")
            env_res, args_res = _pg_env_and_args(restored_mig)
            subprocess.run(
                ["pg_restore", "--no-owner", "--no-acl", *args_res, str(dump_file)],
                env={**os.environ, **env_res},
                check=True,
                capture_output=True,
            )
            with psycopg.connect(db.dsn(restored_mig)) as check_conn:
                r_conn = check_conn.execute(
                    "SELECT token_ciphertext, loading_mode FROM mcp_connection WHERE id = %s",
                    (conn_id,),
                ).fetchone()
                assert r_conn is not None and r_conn[1] == "auto"
                assert (
                    secrets.open(
                        str(r_conn[0]),
                        McpRepository.purpose((tenant_id, workspace_id, user_id), conn_id),
                    )["token"]
                    == "legacy-0021-secret"
                )
                r_cat = check_conn.execute(
                    "SELECT slug, asset_type FROM plugin_catalog_item WHERE slug = 'rt_priv_probe'"
                ).fetchone()
                assert r_cat == ("rt_priv_probe", "mcp_remote")


@pytest.mark.anyio
async def test_plugin_isolation_promote_disable_fencing_and_checkpoint_recovery(
    targets, monkeypatch
):
    run_url, _ = targets("lesson28_full_lifecycle")
    assert db.migrate() == "applied"
    engine = install_prompts(
        create_engine(run_url.replace("postgresql://", "postgresql+psycopg://"))
    )
    key = Fernet.generate_key().decode()

    async with live_mcp_server(require_token="user-a-personal-tok") as mcp_base:
        settings = Settings(
            database_url=run_url.replace("postgresql://", "postgresql+psycopg://"),
            compass_model_encryption_key=key,
            compass_mcp_local_fixture_origins=mcp_base,
            compass_mcp_enforce_allowlist=False,
            compass_mcp_allow_private_network=True,
            compass_context_runtime_enabled=True,
        )
        monkeypatch.setattr(plugins_api, "get_engine", lambda: engine)
        monkeypatch.setattr(plugins_api, "get_settings", lambda: settings)

        try:
            # 1) Seed built-in presets idempotently
            first_seed = sync_builtin_presets(engine)
            second_seed = sync_builtin_presets(engine)
            assert len(first_seed) >= 2 and first_seed == second_seed

            tenant_id, workspace_id = uuid4(), uuid4()
            user_a = TrustedContext(
                actor_user_id=uuid4(),
                scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
                purpose="plugin_use",
            )
            user_b = TrustedContext(
                actor_user_id=uuid4(),
                scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
                purpose="plugin_use",
            )
            tenant_admin = TrustedContext(
                actor_user_id=uuid4(),
                scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
                purpose="plugin_review",
            )

            # 2) User A tries bad endpoint with enabled=True -> blocked by quality gate!
            with pytest.raises(ModelError, match="validation_failed"):
                await plugins_api.create_plugin_connection(
                    user_a,
                    PluginConnectionSaveInput(
                        name="坏端点MCP",
                        endpoint="http://169.254.169.254/mcp",
                        authType="none",
                        enabled=True,
                    ),
                )

            # 3) User A creates valid custom MCP connection -> defaults to `deferred`, passed!
            conn_a = await plugins_api.create_plugin_connection(
                user_a,
                PluginConnectionSaveInput(
                    name="华东内网大促MCP",
                    endpoint=f"{mcp_base}/mcp",
                    authType="bearer",
                    token=SecretStr("user-a-personal-tok"),
                    enabled=True,
                ),
            )
            assert conn_a.loading_mode == "deferred"
            assert conn_a.check_status == "passed"
            assert conn_a.has_token is True
            assert "user-a-personal-tok" not in conn_a.model_dump_json()

            # Empty token patch preserves encrypted token; changing endpoint to dead URL blocks!
            patched_a = await plugins_api.update_plugin_connection(
                conn_a.id,
                user_a,
                PluginConnectionPatchInput(revision=conn_a.revision, name="华东内网大促MCP-v2"),
            )
            assert patched_a.has_token is True

            with pytest.raises(ModelError, match="validation_failed"):
                await plugins_api.update_plugin_connection(
                    conn_a.id,
                    user_a,
                    PluginConnectionPatchInput(
                        revision=patched_a.revision,
                        endpoint="http://127.0.0.1:9/mcp",
                        token=SecretStr("user-a-personal-tok"),
                        enabled=True,
                    ),
                )

            # 4) Cross-user isolation: User B cannot see, probe, patch, or delete User A's conn
            list_b = plugins_api.list_plugin_connections(user_b)
            assert list_b.items == []
            with pytest.raises(ModelError, match="not_found"):
                await plugins_api.probe_plugin_connection(
                    user_b, PluginConnectionProbeInput(connectionId=conn_a.id)
                )
            with pytest.raises(ModelError, match="not_found"):
                plugins_api.delete_plugin_connection(
                    conn_a.id, user_b, PluginConnectionDeleteInput(revision=patched_a.revision)
                )

            # 5) One-click promote User A's custom connection -> Admin approve -> User B connects
            svc = PluginCatalogService(engine)
            draft = svc.create_draft(
                user_a,
                PluginCatalogCreate(
                    slug="east_promo_internal",
                    name="华东大促协同插件",
                    summary="供华东空间成员复用的大促与竞品价格远程 MCP",
                    endpoint=f"{mcp_base}/mcp",
                    authType="bearer",
                    visibility="tenant_private",
                    fromConnectionId=conn_a.id,
                ),
            )
            with Session(engine) as s:
                cat_db = s.get(PluginCatalogItem, draft.id)
                assert cat_db is not None
                assert "user-a-personal-tok" not in json.dumps(cat_db.last_check_json or {})

            policy = EndpointPolicy(
                "", mcp_base, enforce_allowlist=False, allow_private_network=True
            )
            checked_draft = await svc.run_check(
                user_a,
                draft.id,
                PluginCheckInput(token=SecretStr("user-a-personal-tok")),
                policy,
            )
            assert checked_draft.last_check is not None and checked_draft.last_check.passed is True
            pending = svc.submit_for_review(
                user_a, checked_draft.id, PluginCatalogSubmitInput(revision=checked_draft.revision)
            )
            assert pending.status == "pending_review"

            published = svc.review(
                tenant_admin,
                pending.id,
                PluginCatalogReviewInput(revision=pending.revision, decision="approve"),
                is_platform_admin=False,
            )
            assert published.status == "published"

            mkt_b = svc.list_marketplace(user_b)
            assert any(item.id == published.id for item in mkt_b.items)
            conn_b = await plugins_api.create_plugin_connection(
                user_b,
                PluginConnectionSaveInput(
                    catalogItemId=published.id,
                    name="B的大促插件",
                    authType="bearer",
                    token=SecretStr("user-a-personal-tok"),
                    enabled=True,
                ),
            )
            assert conn_b.enabled is True
            repo = McpRepository(engine, key)
            owner_b = (tenant_id, workspace_id, user_b.actor_user_id)
            loaded_before = repo.load(owner_b)
            assert len(loaded_before) == 1
            assert repo.current(loaded_before[0]) is True

            # 6) Admin one-click disable blocks both new Runs (`load`) and in-flight (`current`)!
            disabled = svc.disable(
                tenant_admin,
                published.id,
                PluginDisableInput(revision=published.revision, reason="紧急演练下架"),
                is_platform_admin=False,
            )
            assert disabled.status == "disabled"
            assert repo.load(owner_b) == ()
            assert repo.current(loaded_before[0]) is False

            # 7) DurableRuntime Checkpoint persistence & recovery + ContextOps Analytics projection!
            rt_store = create_store(engine, settings)
            chat_ctx = TrustedContext(
                actor_user_id=user_a.actor_user_id,
                scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
                purpose="chat",
            )
            submit_res = rt_store.submit(
                SessionSubmit(
                    requestId=uuid4(),
                    question="查询双十一大促排期",
                    selection=cast(Any, {"mode": "fixed", "provider_id": PROVIDER_ID}),
                ),
                chat_ctx,
            )
            run_id = UUID(submit_res["runId"])
            pool = _static_entries(include_searcher=True)
            promo_entry = _mcp_tool(
                conn_a.id, "华东内网大促MCP", "get_promotion_schedule", "查询双十一大促排期"
            )
            pool[promo_entry.name] = promo_entry

            journal_1 = claim(rt_store, run_id)
            journal_1.tool_entries = pool
            journal_1.default_mcp_server_ids = frozenset({conn_a.id})
            journal_1.mcp_loading_modes = {conn_a.id: "deferred"}
            journal_1.settings = settings
            tool_assembly.freeze_work_entry(
                journal_1,
                requires_plan=False,
                required_tools=frozenset(),
                is_semantic_maintainer=False,
            )
            tok_path = execution_path.set("root")
            try:
                ts_receipt = await tool_assembly.execute_tool_search(
                    journal_1,
                    {},
                    ToolSearchInput(query="select:get_promotion_schedule", maxResults=5),
                    tool_exec_ctx(),
                )
                assert ts_receipt.status == "ok"

                # Simulate fresh assembly reading checkpointed `tools/v3/discovered/root` from PG!
                with rt_store.transaction() as tx:
                    draft_in = GenerateInput(
                        messages=[ChatMessage(role="user", content="继续")],
                        tools=[e.definition for e in pool.values() if e.definition is not None],
                    )
                    ctx_ns = type(
                        "Ctx",
                        (),
                        {
                            "scope_profile": "tenant",
                            "task": "query",
                            "scene": "SC-01",
                            "phase": "query",
                        },
                    )()
                    journal_1.discovered_tools_by_path = {}  # clear memory cache to force DB read
                    assembled_draft, trace = tool_assembly.assemble(
                        journal_1,
                        tx,
                        ctx_ns,
                        draft_in,
                        {"plugins": True, "database": True, "sandbox": True},
                    )
                    exposed_names = [t.function.name for t in (assembled_draft.tools or [])]
                    assert promo_entry.name in exposed_names
                    assert trace["activated_deferred_count"] == 1

                    # Record public tool_search execution node + ContextDecisionSummary & Analytics
                    step_id = uuid4()
                    now = datetime.now(UTC)
                    run_row = tx.get(AgentRun, run_id)
                    assert run_row is not None
                    run_row.public_view = {
                        **run_row.public_view,
                        "objects": {
                            "ts1": {
                                "kind": "execution.node",
                                "value": {
                                    "id": str(uuid4()),
                                    "kind": "tool",
                                    "title": "检索按需工具",
                                    "status": "completed",
                                    "startedAtMs": 1000,
                                    "endedAtMs": 1004,
                                    "origin": {"kind": "builtin", "toolName": "tool_search"},
                                },
                            }
                        },
                    }
                    tx.add(
                        ContextDecisionSummary(
                            id=uuid4(),
                            tenant_id=tenant_id,
                            workspace_id=workspace_id,
                            run_id=run_id,
                            step_id=step_id,
                            call_id=None,
                            trace_id=None,
                            snapshot_ref="snap_pg_1",
                            scene_id="SC-01",
                            task="query",
                            phase="context",
                            policy_digest="a" * 64,
                            prompt_generation=1,
                            semantic_version=None,
                            duration_ms=10,
                            tokens_candidate=1800,
                            tokens_selected=1500,
                            tokens_after_compaction=1500,
                            token_limit=32000,
                            cache_hit_tokens=500,
                            candidate_count=3,
                            selected_count=3,
                            omitted_count=0,
                            security_blocked_count=0,
                            redacted_count=0,
                            compaction_applied=False,
                            status="completed",
                            error_code=None,
                            source_breakdown_json=[],
                            funnel_json=[],
                            decisions_json={"items": [], "toolAssembly": trace},
                            created_at=now,
                        )
                    )

                analytics = Analytics(
                    rt_store,
                    TrustedContext(
                        actor_user_id=user_a.actor_user_id,
                        scope=TenantScope(
                            kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id
                        ),
                        purpose="contextops_read",
                    ),
                )
                ov = analytics.overview(ContextOpsFilter(window="24h"))
                assert ov.tool_search_run_count == 1
                assert ov.tool_search_call_count == 1
                assert ov.tool_search_hit_rate == 1.0
            finally:
                execution_path.reset(tok_path)
        finally:
            engine.dispose()
