"""Unit and protocol tests for Lesson 31 Enterprise MCP Gateway bridge in Compass Agent."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
from uuid import UUID, uuid4

import pytest
from compass_agent.execution_context import current_execution
from compass_agent.runtime.control import OwnerKey, RunRegistry
from compass_agent.runtime.public_visibility import public_event
from compass_agent.schemas import RunExecutionNode, TenantScope, TrustedContext
from compass_agent.tools.contracts import ToolBudget, ToolExecutionContext
from compass_agent.tools.mcp.client import EndpointPolicy
from compass_agent.tools.mcp.gateway_bridge import (
    GATEWAY_CONNECTION_ID,
    GATEWAY_MCP_AUDIENCE,
    extract_mcp_app_ref,
    policy_from_gateway_meta,
    sign_gateway_obo_token,
)
from compass_agent.tools.mcp.service import McpRun
from compass_agent.tools.tool_search_engine import (
    build_deferred_catalog_hint,
    extract_tool_display_meta,
)
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route


def test_obo_token_signature_and_claims_parity():
    secret = "test_gateway_secret_965"
    tenant_id = UUID("99500000-0000-4000-8000-000000000010")
    workspace_id = UUID("99500000-0000-4000-8000-000000000021")
    user_id = UUID("99500000-0000-4000-8000-000000000003")
    run_id = uuid4()

    token = sign_gateway_obo_token(
        secret,
        tenant_id=tenant_id,
        workspace_id=workspace_id,
        user_id=user_id,
        actor_label="林清",
        roles=("analyst",),
        caller_role="root",
        run_id=run_id,
    )
    assert token.startswith("cgw_obo_")
    encoded, sig = token[len("cgw_obo_") :].split(".", 1)
    expected_sig = hmac.new(
        secret.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256
    ).hexdigest()
    assert sig == expected_sig

    padded = encoded + "=" * (-len(encoded) % 4)
    claims = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    assert claims["iss"] == "compass-agent"
    assert claims["aud"] == GATEWAY_MCP_AUDIENCE
    assert claims["tenantId"] == str(tenant_id)
    assert claims["workspaceId"] == str(workspace_id)
    assert claims["userId"] == str(user_id)
    assert claims["roles"] == ["analyst"]
    assert claims["sourceKind"] == "compass_run"
    assert claims["runId"] == str(run_id)


def test_policy_mapping_and_mcp_app_visibility_for_analyst():
    p_l1 = policy_from_gateway_meta({"gateway": {"riskTier": "L1_read_only"}})
    assert (p_l1.effect, p_l1.approval) == ("read_only", "none")

    p_l2 = policy_from_gateway_meta({"gateway": {"riskTier": "L2_governed_auto"}})
    assert (p_l2.effect, p_l2.approval) == ("local_artifact", "none")

    p_l3 = policy_from_gateway_meta({"gateway": {"riskTier": "L3_hitl_write"}})
    assert (p_l3.effect, p_l3.approval) == ("external_write", "required")

    app_ref = extract_mcp_app_ref(
        {
            "gateway": {"traceId": "tr_965_demo", "serverSlug": "data-profiling-bi-mcp"},
            "ui": {
                "resourceUri": "ui://data-explorer/metric-drilldown",
                "serverSlug": "data-profiling-bi-mcp",
                "title": "经营数据下钻分析服务",
            },
        },
        None,
        {"region": "east", "dimension": "channel", "nested": {"ignored": 1}},
    )
    assert app_ref is not None
    assert app_ref["resourceUri"] == "ui://data-explorer/metric-drilldown"
    assert app_ref["serverSlug"] == "data-profiling-bi-mcp"
    assert app_ref["initialArgs"] == {"region": "east", "dimension": "channel"}
    assert app_ref["traceId"] == "tr_965_demo"

    # Reject malicious javascript: URI
    assert (
        extract_mcp_app_ref(
            {"ui": {"resourceUri": "javascript:alert(1)", "serverSlug": "bad-mcp"}},
            None,
            {},
        )
        is None
    )

    # Analyst (details=False) MUST still receive mcpApp in RunExecutionNode!
    node = RunExecutionNode.model_validate(
        {
            "id": str(uuid4()),
            "revision": 2,
            "kind": "tool",
            "status": "completed",
            "title": "explore_metric_drilldown",
            "startedAtMs": 1000,
            "endedAtMs": 1050,
            "mcpApp": app_ref,
        }
    )
    raw_event = {
        "type": "view.upsert",
        "payload": {
            "objectId": str(node.id),
            "revision": 2,
            "kind": "execution.node",
            "value": node.model_dump(mode="json", by_alias=True, exclude_none=True),
        },
    }
    analyst_projected = public_event(raw_event, details=False)
    assert analyst_projected["payload"]["value"]["mcpApp"] == app_ref
    assert "detail" not in analyst_projected["payload"]["value"]


class _DummyBudget(ToolBudget):
    def start_tool(self) -> None:
        return None


def test_mcp_run_discovers_gateway_tools_extracts_ui_and_syncs_l3_approval():
    asyncio.run(_run_gateway_bridge_flow())


async def _run_gateway_bridge_flow():
    import uvicorn

    state: dict[str, object] = {
        "propose_calls": 0,
        "decide_calls": 0,
        "last_call_meta": None,
        "auth_headers": [],
    }

    async def handle_mcp(request: Request) -> Response:
        auth = request.headers.get("authorization", "")
        cast_list = state["auth_headers"]
        assert isinstance(cast_list, list)
        cast_list.append(auth)
        body = await request.json()
        req_id = body.get("id")
        method = body.get("method")
        params = body.get("params") or {}
        if req_id is None:
            return Response(status_code=202)
        if method == "initialize":
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {"tools": {"listChanged": True}},
                        "serverInfo": {"name": "compass-mcp-gateway", "version": "0.1.0"},
                    },
                },
                headers={"Mcp-Session-Id": "sess-test-965"},
            )
        if method == "tools/list":
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {
                                "name": "gateway_search_tools",
                                "description": "Search tools",
                                "inputSchema": {"type": "object", "properties": {}},
                            },
                            {
                                "name": "mcp_data_profiling_bi_mcp__explore_metric_drilldown",
                                "description": "多维经营指标实时下钻探索与渠道拆解。",
                                "inputSchema": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "properties": {
                                        "region": {"type": "string", "description": "区域"}
                                    },
                                },
                                "_meta": {
                                    "gateway": {
                                        "serverSlug": "data-profiling-bi-mcp",
                                        "serverName": "经营数据下钻分析服务",
                                        "remoteToolName": "explore_metric_drilldown",
                                        "riskTier": "L1_read_only",
                                    },
                                    "ui": {
                                        "resourceUri": "ui://data-explorer/metric-drilldown",
                                        "serverSlug": "data-profiling-bi-mcp",
                                        "title": "经营数据下钻分析服务",
                                    },
                                },
                            },
                            {
                                "name": "mcp_omni_marketing_ops_mcp__adjust_campaign_budget",
                                "description": "调整营销投放日预算上限。",
                                "inputSchema": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "properties": {
                                        "budget_delta": {
                                            "type": "number",
                                            "description": "预算调整",
                                        }
                                    },
                                },
                                "_meta": {
                                    "gateway": {
                                        "serverSlug": "omni-marketing-ops-mcp",
                                        "serverName": "全渠道营销运营执行服务",
                                        "remoteToolName": "adjust_campaign_budget",
                                        "riskTier": "L3_hitl_write",
                                    }
                                },
                            },
                        ]
                    },
                }
            )
        if method == "tools/call":
            state["last_call_meta"] = params.get("_meta")
            name = params.get("name")
            if name == "mcp_data_profiling_bi_mcp__explore_metric_drilldown":
                return JSONResponse(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": '{"gmv": 1280000}'}],
                            "structuredContent": {"gmv": 1280000},
                            "isError": False,
                            "_meta": {
                                "gateway": {
                                    "traceId": "tr_live_965",
                                    "serverSlug": "data-profiling-bi-mcp",
                                },
                                "ui": {
                                    "resourceUri": "ui://data-explorer/metric-drilldown",
                                    "serverSlug": "data-profiling-bi-mcp",
                                    "title": "经营数据下钻分析服务",
                                },
                            },
                        },
                    }
                )
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": '{"newDailyBudget": 100000}'}],
                        "structuredContent": {"newDailyBudget": 100000},
                        "isError": False,
                        "_meta": {"gateway": {"traceId": "tr_l3_965"}},
                    },
                }
            )
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {}})

    async def handle_propose(request: Request) -> Response:
        state["propose_calls"] = int(state["propose_calls"]) + 1  # type: ignore[arg-type]
        return JSONResponse(
            {
                "approvalId": "96500000-0000-4000-8000-000000000999",
                "proposalHash": "a" * 64,
                "idempotencyKey": "idem_l3_test_965",
                "expiresAt": "2099-01-01T00:00:00Z",
                "summary": "待审批高风险网关操作：全渠道营销运营执行服务 · adjust_campaign_budget",
            }
        )

    async def handle_decide(request: Request) -> Response:
        state["decide_calls"] = int(state["decide_calls"]) + 1  # type: ignore[arg-type]
        return JSONResponse(
            {"ok": True, "status": "approved", "idempotencyKey": "idem_l3_test_965"}
        )

    mock_app = Starlette(
        routes=[
            Route("/mcp", handle_mcp, methods=["POST"]),
            Route("/internal/v1/approvals/propose", handle_propose, methods=["POST"]),
            Route("/internal/v1/approvals/{approval_id}/decide", handle_decide, methods=["POST"]),
        ]
    )

    config = uvicorn.Config(mock_app, host="127.0.0.1", port=0, log_level="error")
    server = uvicorn.Server(config)
    serve_task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)
    sockets = server.servers[0].sockets
    port = sockets[0].getsockname()[1]
    gateway_url = f"http://127.0.0.1:{port}"

    tenant_id = UUID("99500000-0000-4000-8000-000000000010")
    workspace_id = UUID("99500000-0000-4000-8000-000000000021")
    user_id = UUID("99500000-0000-4000-8000-000000000003")
    owner = (tenant_id, workspace_id, user_id)
    policy = EndpointPolicy(
        "",
        gateway_url,
        enforce_allowlist=True,
        allow_private_network=False,
    )
    mcp_run = McpRun(
        None,
        policy,
        owner,
        defer_catalog_limit=True,
        selected_connection_ids=frozenset({GATEWAY_CONNECTION_ID}),
        gateway_url=gateway_url,
        gateway_secret="secret_965",
        actor_roles=("analyst",),
        actor_display_name="林清",
        run_id=uuid4(),
    )
    try:
        await mcp_run.open()
        names = {e.name for e in mcp_run.entries}
        # gateway_search_tools is deduplicated in favor of Agent's local tool_search
        assert names == {
            "mcp_data_profiling_bi_mcp__explore_metric_drilldown",
            "mcp_omni_marketing_ops_mcp__adjust_campaign_budget",
        }
        hint = build_deferred_catalog_hint(mcp_run.entries)
        assert "经营数据下钻分析服务" in hint
        assert "全渠道营销运营执行服务" in hint

        by_name = {e.name: e for e in mcp_run.entries}
        l1_tool = by_name["mcp_data_profiling_bi_mcp__explore_metric_drilldown"]
        l3_tool = by_name["mcp_omni_marketing_ops_mcp__adjust_campaign_budget"]
        assert extract_tool_display_meta(l1_tool)[:2] == (
            "explore_metric_drilldown",
            "经营数据下钻分析服务",
        )
        assert (l1_tool.policy.effect, l1_tool.policy.approval) == ("read_only", "none")
        assert l1_tool.governance.scheduler_allowed is True
        assert l1_tool.governance.subagent_allowed is True
        assert (l3_tool.policy.effect, l3_tool.policy.approval) == ("external_write", "required")
        assert l3_tool.governance.scheduler_allowed is False
        assert l3_tool.governance.subagent_allowed is False
        assert l3_tool.prepare_approval is not None

        trusted = TrustedContext(
            actor_user_id=user_id,
            scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
            purpose="chat",
        )
        registry = RunRegistry()
        run_ctrl = registry.register(OwnerKey.from_context(trusted))
        step_id = uuid4()
        ctx = ToolExecutionContext(
            trusted=trusted,
            run_id=run_ctrl.id,
            step_id=step_id,
            control=run_ctrl,
            budget=_DummyBudget(),
            visible_names=frozenset(names),
            call_id="call_l1_1",
        )

        # 1. Execute L1 UI tool -> receipt carries mcp_app
        assert l1_tool.binding is not None
        receipt_l1 = await mcp_run.execute(l1_tool.binding, {"region": "east"}, ctx)
        assert receipt_l1.status == "ok"
        assert receipt_l1.mcp_app is not None
        assert receipt_l1.mcp_app["resourceUri"] == "ui://data-explorer/metric-drilldown"

        # 2. Prepare L3 HITL approval -> pre-registers with gateway
        ctx_l3 = ToolExecutionContext(
            trusted=trusted,
            run_id=run_ctrl.id,
            step_id=step_id,
            control=run_ctrl,
            budget=_DummyBudget(),
            visible_names=frozenset(names),
            call_id="call_l3_1",
        )
        prepared_app = await l3_tool.prepare_approval({"budget_delta": -20000}, ctx_l3)
        assert prepared_app is not None
        assert state["propose_calls"] == 1
        assert prepared_app.private["gatewayApprovalId"] == "96500000-0000-4000-8000-000000000999"

        # 3. Simulate journal resume with approved proposal -> syncs decide + forwards _meta
        class _StubJournal:
            approved_proposal = {
                **prepared_app.private,
                "callId": "call_l3_1",
                "stepId": str(step_id),
                "deciderUserId": "99500000-0000-4000-8000-000000000002",
            }
            approved_proposals: list[dict] = []

        tok = current_execution.set(_StubJournal())  # type: ignore[arg-type]
        try:
            assert l3_tool.binding is not None
            receipt_l3 = await mcp_run.execute(l3_tool.binding, {"budget_delta": -20000}, ctx_l3)
            assert receipt_l3.status == "ok"
            assert state["decide_calls"] == 1
            assert state["last_call_meta"] == {
                "approval": {
                    "approvalId": "96500000-0000-4000-8000-000000000999",
                    "idempotencyKey": "idem_l3_test_965",
                }
            }
        finally:
            current_execution.reset(tok)
    finally:
        await mcp_run.close()
        server.should_exit = True
        await serve_task


@pytest.mark.anyio
async def test_run_service_discovers_gateway_tools_with_journal_actor_context() -> None:
    """P0-1 regression: RunService._discover_tools must invoke journal.actor_context()
    when journal.access is a plain callable lambda (as wired by DurableRuntime)."""
    from compass_agent.runtime.service import RunService

    captured_scopes: list[dict[str, object]] = []

    class _FakeToolLoader:
        gateway_enabled = True

        async def discover(self, context, control, **options):
            from compass_agent.tools.mcp.gateway_bridge import current_gateway_actor_scope

            scope = current_gateway_actor_scope()
            captured_scopes.append(
                {
                    "roles": scope.get("roles", ()),
                    "display_name": scope.get("display_name", ""),
                    "caller_role": scope.get("caller_role", ""),
                }
            )
            return None

    class _FakeControl:
        id = UUID("99500000-0000-4000-8000-000000000099")

        async def perform(self, fn):
            return await fn()

    class _FakeJournal:
        access = staticmethod(lambda: None)
        schedule_tools = False
        scheduled = False

        @staticmethod
        async def actor_context() -> dict[str, object]:
            return {"roles": ["admin", "ops_manager"], "displayName": "张主管"}

    svc = object.__new__(RunService)
    svc.tool_loader = _FakeToolLoader()  # type: ignore[assignment]
    svc.schedules = None

    trusted = TrustedContext(
        actor_user_id=UUID("99500000-0000-4000-8000-000000000002"),
        scope=TenantScope(
            kind="tenant",
            tenant_id=UUID("99500000-0000-4000-8000-000000000010"),
            workspace_id=UUID("99500000-0000-4000-8000-000000000021"),
        ),
        purpose="chat",
    )

    await svc._discover_tools(trusted, _FakeControl(), _FakeJournal())
    assert captured_scopes == [
        {
            "roles": ("admin", "ops_manager"),
            "display_name": "张主管",
            "caller_role": "root",
        }
    ]


def test_require_tool_bindings_allows_frozen_gateway_tools_without_personal_connection() -> None:
    """Regression: require_tool_bindings must accept frozen enterprise MCP Gateway tools
    (GATEWAY_CONNECTION_ID) without requiring a personal McpConnection row in agent/main."""
    from types import SimpleNamespace

    from compass_agent.context_runtime.pipeline import require_tool_bindings
    from compass_agent.models.errors import ModelError

    tool_alias = "mcp_compass_dynamic_dashboard_mcp__render_dashboard_app"
    trusted = TrustedContext(
        actor_user_id=UUID("99500000-0000-4000-8000-000000000002"),
        scope=TenantScope(
            kind="tenant",
            tenant_id=UUID("99500000-0000-4000-8000-000000000010"),
            workspace_id=UUID("99500000-0000-4000-8000-000000000021"),
        ),
        purpose="chat",
    )

    class _FakeSession:
        def __init__(self, binding: object | None) -> None:
            self._binding = binding

        def scalar(self, _stmt):
            return self._binding

        def get(self, _model, _pk):
            return None

    gw_binding = SimpleNamespace(
        alias=tool_alias,
        original_name=tool_alias,
        config_ref=str(GATEWAY_CONNECTION_ID),
        config_revision=1,
    )
    require_tool_bindings(_FakeSession(gw_binding), uuid4(), trusted, [tool_alias])

    # A personal MCP binding whose McpConnection row is missing must still be rejected.
    missing_personal = SimpleNamespace(
        alias="mcp_deadbeef_1234",
        original_name="some_personal_tool",
        config_ref=str(uuid4()),
        config_revision=1,
    )
    with pytest.raises(ModelError) as exc_info:
        require_tool_bindings(
            _FakeSession(missing_personal), uuid4(), trusted, ["mcp_deadbeef_1234"]
        )
    assert exc_info.value.code == "context_access_changed"
