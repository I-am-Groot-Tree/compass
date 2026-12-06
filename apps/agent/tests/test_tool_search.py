"""Lesson 28 Tool Search engine, dynamic assembly, prefix-cache & observability unit tests."""

from __future__ import annotations

from dataclasses import replace
from time import perf_counter
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from compass_agent.context_runtime import tool_assembly
from compass_agent.execution_context import execution_path
from compass_agent.observability.privacy import fields as privacy_fields
from compass_agent.runtime.execution_trace import TITLES, ExecutionTrace
from compass_agent.schemas import (
    RunProgressEvent,
    StepStarted,
    StepStartedPayload,
    ToolCall,
    ToolDefinition,
    ToolFunction,
)
from compass_agent.tools.assembler import AssemblyInput, assemble_step, should_direct_stream
from compass_agent.tools.builtin.tool_search import ToolSearchInput
from compass_agent.tools.catalog import TOOLS
from compass_agent.tools.catalog_contracts import CatalogContext
from compass_agent.tools.contracts import (
    ExecutionReceipt,
    InProcessBinding,
    McpBinding,
    RegisteredTool,
    ToolGovernance,
    ToolPolicy,
    json_bytes,
)
from compass_agent.tools.registry import bounded_payload, parse_arguments, validate_catalog
from compass_agent.tools.tool_search_engine import (
    build_deferred_catalog_hint,
    search_deferred_pool,
)

from tests.test_tool_dispatcher import context as tool_exec_ctx


async def _noop(*_args: object, **_kwargs: object) -> ExecutionReceipt:
    return ExecutionReceipt("test", "ok", "confirmed")


def _static_entries(*, include_searcher: bool = True) -> dict[str, RegisteredTool]:
    ctx = CatalogContext(
        frozenset(),
        database=True,
        sandbox=True,
        workflow=True,
        tool_searcher=_noop if include_searcher else None,
    )
    out: dict[str, RegisteredTool] = {}
    for spec in TOOLS:
        # This MCP comparison runs with no Memory service configured.
        if spec.capability == "memory" and not spec.available(ctx):
            continue
        defn = spec.definition(ctx)
        if defn is None:
            continue
        out[spec.name] = RegisteredTool(
            spec.name,
            defn,
            ToolPolicy(),
            InProcessBinding(_noop),
            parse_arguments,
            lambda *_: None,
            bounded_payload,
            governance=spec.governance,
            completion=spec.name == "final_answer",
        )
    return out


def _mcp_tool(
    server_id: UUID,
    server_name: str,
    remote_name: str,
    description: str,
) -> RegisteredTool:
    prefix = server_id.hex[:8]
    canonical = f"mcp_{prefix}_{remote_name}"
    params = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "region": {"type": "string", "description": "经营大区名称（如华东、华南、华北、西南）"},
            "warehouse_code": {"type": "string", "description": "区域中心仓或前置仓编码"},
            "sku_code": {"type": "string", "description": "核心商品标准 SKU 编码"},
            "channel": {
                "type": "string",
                "description": "销售与履约渠道名称（全渠道、天猫、小程序）",
            },
            "window_days": {"type": "integer", "description": "滚动统计周期天数（7..90）"},
            "include_safety_buffer": {
                "type": "boolean",
                "description": "是否计算寒潮大促安全库存缓冲系数与在途损耗折算",
            },
        },
        "required": ["sku_code"],
    }
    return RegisteredTool(
        canonical,
        ToolDefinition(
            function=ToolFunction(
                name=canonical,
                description=f"{server_name} / {remote_name}: {description}",
                parameters=params,
            )
        ),
        ToolPolicy(),
        McpBinding(server_id, 1, remote_name, "sha256_demo"),
        parse_arguments,
        lambda *_: None,
        bounded_payload,
        governance=ToolGovernance(),
        mcp_server_id=server_id,
    )


def test_bm25_cjk_snake_camel_and_select_latency():
    server_a = UUID(int=101)
    server_b = UUID(int=202)
    pool: dict[str, RegisteredTool] = {
        "promo": _mcp_tool(
            server_a,
            "零售大促中心",
            "get_promotion_schedule",
            "按日期与渠道查询双十一及寒潮大促活动排期、满减规则与预算",
        ),
        "price": _mcp_tool(
            server_a,
            "零售大促中心",
            "getCompetitorPrices",
            "查询核心单品在天猫与京东竞品平台的实时券后到手价差",
        ),
        "stock": _mcp_tool(
            server_b,
            "供应链仓储套件",
            "check_east_stock_gap",
            "按大区与前置仓排查安全库存缺口及建议补货调拨量",
        ),
    }
    for idx in range(197):
        item = _mcp_tool(
            server_b,
            "企业扩展池",
            f"enterprise_aux_metric_{idx:03d}",
            f"辅助经营诊断指标批次 {idx} 的归档日志与月度汇总对账",
        )
        pool[item.name] = item

    assert len(pool) == 200
    started = perf_counter()
    hits_cjk = search_deferred_pool(pool, "大促 排期 满减", max_results=5)
    elapsed_ms = (perf_counter() - started) * 1000
    assert elapsed_ms <= 10.0, f"BM25 over 200 tools took {elapsed_ms:.2f} ms (> 10 ms)"
    assert hits_cjk and hits_cjk[0].remote_name == "get_promotion_schedule"

    hits_camel = search_deferred_pool(pool, "competitor price 券后", max_results=3)
    assert hits_camel and hits_camel[0].remote_name == "getCompetitorPrices"

    hits_select = search_deferred_pool(
        pool,
        "select:get_promotion_schedule,供应链仓储套件/check_east_stock_gap",
        max_results=5,
    )
    assert [h.remote_name for h in hits_select] == [
        "get_promotion_schedule",
        "check_east_stock_gap",
    ]
    assert all(h.match_kind == "exact_select" for h in hits_select)


def test_default_deferred_token_saving_prefix_stability_and_sc39_chitchat():
    pool = _static_entries(include_searcher=True)
    server_id = UUID(int=888)
    scale_tools = [
        _mcp_tool(
            server_id,
            "远山全链路MCP",
            f"retail_ops_tool_{i:02d}",
            f"查询第 {i} 类仓储补货、渠道结算、物流履约、会员复购与促销排期指标明细数据",
        )
        for i in range(26)
    ]
    for item in scale_tools:
        pool[item.name] = item

    # 1) Default `deferred` mode compresses external MCP declarations >= 70%
    inp = AssemblyInput(
        scope_profile="tenant",
        caller_role="root",
        task="query",
        scene_id="SC-01",
        phase="query",
        selected_mcp_server_ids=frozenset({server_id}),
        default_mcp_server_ids=frozenset({server_id}),
        mcp_loading_modes={server_id: "deferred"},
        tool_search_mode="auto",
    )
    step1 = assemble_step(pool, inp)
    validate_catalog(step1.definitions)
    assert step1.trace.tool_search_active is True
    assert "tool_search" in {d.function.name for d in step1.definitions}
    assert step1.trace.deferred_universe_count == 26
    assert step1.trace.token_saving_ratio >= 0.70

    ext_full_bytes = len(
        json_bytes([t.definition.model_dump() for t in scale_tools if t.definition])
    )
    ts_def = next(d for d in step1.definitions if d.function.name == "tool_search")
    hint_bytes = len(build_deferred_catalog_hint(scale_tools).encode("utf-8"))
    ext_initial_bytes = len(json_bytes(ts_def.model_dump())) + hint_bytes
    ext_saving_ratio = (ext_full_bytes - ext_initial_bytes) / ext_full_bytes
    assert ext_saving_ratio >= 0.70

    # 2) Step 2 activation strictly appends at tail and keeps prefix_digest 100% identical
    activated = (scale_tools[3].name, scale_tools[9].name)
    step2 = assemble_step(pool, replace(inp, discovered_tool_names=activated))
    validate_catalog(step2.definitions)
    assert step2.trace.prefix_digest == step1.trace.prefix_digest
    assert [d.model_dump() for d in step2.definitions[: len(step1.definitions)]] == [
        d.model_dump() for d in step1.definitions
    ]
    assert [d.function.name for d in step2.definitions[len(step1.definitions) :]] == list(activated)
    assert [x.name for x in step2.trace.exposed if x.channel == "tool_search_activated"] == list(
        activated
    )

    # 3) SC-39 pure chitchat direct-stream is NOT broken by default_mcp_server_ids!
    chitchat_inp = replace(inp, scene_id="SC-39")
    assert should_direct_stream(chitchat_inp) is True
    manual_chitchat = replace(inp, scene_id="SC-39", default_mcp_server_ids=frozenset())
    assert should_direct_stream(manual_chitchat) is False


@pytest.mark.anyio
async def test_execute_tool_search_activated_no_match_and_budget_exceeded():
    pool = _static_entries(include_searcher=True)
    server_id = UUID(int=999)
    stock_server_id = UUID(int=777)
    promo = _mcp_tool(
        server_id, "大促服务", "get_promotion_schedule", "查询双十一大促排期与满减规则"
    )
    price = _mcp_tool(server_id, "大促服务", "get_competitor_prices", "查询竞品平台券后价差")
    stock = _mcp_tool(stock_server_id, "仓储套件", "check_stock_gap", "排查前置仓安全库存缺口")
    pool[promo.name] = promo
    pool[price.name] = price
    pool[stock.name] = stock

    mem_state: dict[str, list[str]] = {}
    exec_ctx = tool_exec_ctx()
    universe = {promo.name: promo, price.name: price, stock.name: stock}
    journal = SimpleNamespace(
        store=None,
        run_id=uuid4(),
        tool_selection={},
        default_mcp_server_ids=frozenset({server_id, stock_server_id}),
        mcp_loading_modes={server_id: "deferred", stock_server_id: "deferred"},
        tool_entries=pool,
        deferred_universes={"root": dict(universe)},
        deferred_pools={"root": dict(universe)},
        tool_assembly_stats={"root": {"exposed_count": 12, "declaration_bytes": 4200}},
        settings=SimpleNamespace(
            compass_tool_search_mode="auto",
            compass_tool_search_eager_limit=6,
            compass_tool_search_eager_bytes=16384,
        ),
    )

    path_tok = execution_path.set("root")
    try:
        # Case A: no_match -> status="empty" + payload["status"] == "no_match" + availableServers
        miss = await tool_assembly.execute_tool_search(
            journal,
            mem_state,
            ToolSearchInput(query="完全不存在的量子火箭", maxResults=5),
            exec_ctx,
        )
        miss_payload = cast(dict[str, Any], miss.payload)
        assert miss.status == "empty"
        assert miss_payload["status"] == "no_match"
        assert {s["serverName"] for s in miss_payload["availableServers"]} == {
            "大促服务",
            "仓储套件",
        }

        # Case B: activated -> status="ok" + recorded in mem_state["root"]
        hit = await tool_assembly.execute_tool_search(
            journal,
            mem_state,
            ToolSearchInput(query="双十一 大促 排期", maxResults=1),
            exec_ctx,
        )
        hit_payload = cast(dict[str, Any], hit.payload)
        assert hit.status == "ok"
        assert hit_payload["status"] == "activated"
        assert promo.name in mem_state["root"]
        assert stock.name not in mem_state["root"]

        # Case C: budget_exceeded when all 32 slots are already occupied
        journal.tool_assembly_stats["root"]["exposed_count"] = 32
        over = await tool_assembly.execute_tool_search(
            journal,
            mem_state,
            ToolSearchInput(query="select:check_stock_gap", maxResults=5),
            exec_ctx,
        )
        over_payload = cast(dict[str, Any], over.payload)
        assert over_payload["status"] == "budget_exceeded"
        assert over_payload["remainingSlots"] == 0
    finally:
        execution_path.reset(path_tok)


def test_otel_privacy_allowlist_and_execution_timeline_titles():
    assert TITLES["tool_search"] == "检索按需工具"

    emitted: list[RunProgressEvent] = []
    trace = ExecutionTrace(emitted.append)
    step_uuid = str(uuid4())
    trace.emit(
        StepStarted(
            type="step.started",
            payload=StepStartedPayload(stepId=step_uuid, stepIndex=1, modelCallId=str(uuid4())),
        )
    )
    trace.bind_calls(
        step_uuid,
        [
            ToolCall.model_validate(
                {
                    "id": "call-ts-1",
                    "type": "function",
                    "function": {"name": "tool_search", "arguments": '{"query":"大促 竞品"}'},
                }
            )
        ],
    )
    tool_node = next(n for n in trace.nodes.values() if n.kind == "tool")
    assert tool_node.title == "检索按需工具"

    cleaned = privacy_fields(
        {
            "tool": "tool_search",
            "tool_operation": "bm25",
            "tool_status": "ok",
            "tool_search_active": True,
            "deferred_count": 26,
            "activated_deferred_count": 2,
            "saved_declaration_tokens": 9200,
            "token_saving_ratio": 0.85,
            "Authorization": "Bearer secret-token",
            "endpoint": "http://10.20.1.88:8198/mcp",
        }
    )
    meta = "langfuse.observation.metadata."
    assert cleaned[f"{meta}tool"] == "tool_search"
    assert cleaned[f"{meta}tool_operation"] == "bm25"
    assert cleaned[f"{meta}tool_search_active"] is True
    assert cleaned[f"{meta}saved_declaration_tokens"] == 9200
    assert "Authorization" not in str(cleaned)
    assert "endpoint" not in str(cleaned)
