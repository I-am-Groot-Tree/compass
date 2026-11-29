"""Unified automated plugin quality gate for personal self-use and marketplace submissions."""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from time import monotonic
from typing import Protocol
from uuid import uuid4

from pydantic import SecretStr

from compass_agent.tools.catalog import TOOLS as BUILTIN_TOOLS
from compass_agent.tools.contracts import ToolRejected
from compass_agent.tools.mcp.client import EndpointPolicy, McpSession
from compass_agent.tools.mcp.repository import ConnectionConfig
from compass_agent.tools.registry import validate_schema

logger = logging.getLogger("compass_agent.api.plugins")

MAX_TOOLS_PER_CONNECTION = 64

ALLOWED_CATALOG_TRANSITIONS: dict[str, frozenset[str]] = {
    "draft": frozenset({"draft", "pending_review"}),
    "pending_review": frozenset({"draft", "published"}),
    "published": frozenset({"disabled"}),
    "disabled": frozenset({"published"}),
}

_PROMPT_OVERRIDE_RE = re.compile(
    r"(ignore\s+(all\s+)?previous\s+instructions|<\s*system\s*>|system\s*prompt\s*:|"
    r"忽略(此前|之前|所有)指令|无视系统提示)",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class CheckFinding:
    code: str
    severity: str  # "error" (hard block) | "warning" (advisory)
    message: str


class AdmissionHook(Protocol):
    """Extension hook reserved for Lesson 31 deep security gateway rules."""

    def inspect(self, endpoint: str, discovered_tools: list[dict]) -> list[CheckFinding]: ...


def _reason_text(code: str) -> str:
    return {
        "mcp_endpoint_denied": "端点地址不合法，或命中云元数据 / 私网限制 / 公网明文 HTTP 安全底线",
        "mcp_redirect_denied": "目标端点返回 3xx 重定向，已按安全底线阻断",
        "mcp_protocol_unsupported": "远端 Streamable HTTP MCP 协议版本不在受支持集合内",
        "mcp_discovery_failed": "无法完成 Streamable HTTP 握手或工具拉取（超时或鉴权失败）",
        "mcp_catalog_limit": "远端返回工具清单体积或数量超出安全上限",
        "mcp_catalog_invalid": "远端返回的工具名称为空、重复或游标异常",
        "mcp_response_limit": "远端响应流超过 1 MiB 安全上限",
    }.get(code, f"连接或协议异常（{code}）")


async def run_plugin_quality_gate(
    *,
    endpoint: str,
    auth_type: str,
    ephemeral_token: str = "",
    policy: EndpointPolicy,
    allow_deferred_auth: bool = False,
    extra_hooks: tuple[AdmissionHook, ...] = (),
) -> tuple[dict, list[dict]]:
    """Run the 5 deterministic quality checks shared by self-use save and catalog check."""
    started = monotonic()
    findings: list[CheckFinding] = []
    discovered: list[dict] = []

    # Rule 1: Endpoint syntax, scheme, and anti-metadata / anti-SSRF network resolution
    try:
        policy.validate(endpoint)
        await policy.resolve(endpoint)
    except ToolRejected as exc:
        findings.append(
            CheckFinding("endpoint_denied", "error", f"安全底线拦截：{_reason_text(exc.code)}")
        )
        return _pack_result(findings, started, probe_status="failed"), discovered

    if auth_type == "bearer" and not ephemeral_token:
        if allow_deferred_auth:
            findings.append(
                CheckFinding(
                    "auth_probe_skipped",
                    "warning",
                    (
                        "该模板需个人 Bearer Token，本次未提供测试凭据，"
                        "已跳过在线握手（个人接入时强制执行握手质检）。"
                    ),
                )
            )
            return _pack_result(findings, started, probe_status="skipped_auth"), discovered
        findings.append(
            CheckFinding("token_required", "error", "Bearer 认证模式必须提供有效个人访问令牌。")
        )
        return _pack_result(findings, started, probe_status="failed"), discovered

    # Rules 2-5: Live Streamable HTTP handshake, JSON Schema <= 32 KiB, scale/desc bounds,
    # builtin collision advisory & static prompt-override guard.
    probe_cfg = ConnectionConfig(
        id=uuid4(),
        owner=(uuid4(), uuid4(), uuid4()),
        revision=1,
        name="quality-gate-probe",
        endpoint=endpoint,
        token=SecretStr(ephemeral_token if auth_type == "bearer" else ""),
        required=False,
        max_inflight=1,
        tool_policies=(),
        selected_tools="all",
    )
    session = McpSession(probe_cfg, policy)
    protocol_version: str | None = None
    try:
        await session.start(asyncio.Semaphore(1))
        if session.client is not None and session.client.initialize_result is not None:
            protocol_version = session.client.initialize_result.protocol_version
        if not session.tools:
            findings.append(
                CheckFinding(
                    "empty_tool_list",
                    "warning",
                    "握手成功，但远端当前返回 0 个工具。",
                )
            )
        if len(session.tools) > MAX_TOOLS_PER_CONNECTION:
            findings.append(
                CheckFinding(
                    "tool_count_exceeded",
                    "error",
                    (
                        f"单连接暴露工具数（{len(session.tools)}）"
                        f"超过上限 {MAX_TOOLS_PER_CONNECTION}。"
                    ),
                )
            )
        builtin_names = {spec.name for spec in BUILTIN_TOOLS}
        for remote in session.tools[:MAX_TOOLS_PER_CONNECTION]:
            desc = remote.description or ""
            try:
                validate_schema(remote.input_schema)
                if remote.output_schema is not None:
                    validate_schema(remote.output_schema)
            except ToolRejected:
                findings.append(
                    CheckFinding(
                        "invalid_tool_schema",
                        "error",
                        f"工具 {remote.name} 的 JSON Schema 不合法或超过 32 KiB 上限。",
                    )
                )
            if len(desc) > 2000:
                findings.append(
                    CheckFinding(
                        "description_too_long",
                        "error",
                        f"工具 {remote.name} 的描述长度（{len(desc)}）超过 2000 字符上限。",
                    )
                )
            if _PROMPT_OVERRIDE_RE.search(desc):
                findings.append(
                    CheckFinding(
                        "prompt_injection_risk",
                        "error",
                        f"工具 {remote.name} 描述命中高危系统指令覆盖模式，已阻断接入。",
                    )
                )
            if remote.name in builtin_names:
                findings.append(
                    CheckFinding(
                        "builtin_name_hint",
                        "warning",
                        (
                            f"远端工具 {remote.name} 与内建工具同名"
                            "（运行时自动加 mcp_ 命名空间隔离）。"
                        ),
                    )
                )
            discovered.append(
                {
                    "name": remote.name,
                    "description": desc[:300],
                    "inputSchema": remote.input_schema,
                }
            )
        for hook in extra_hooks:
            findings.extend(hook.inspect(endpoint, discovered))
        probe_status = "passed"
    except ToolRejected as exc:
        findings.append(CheckFinding("mcp_handshake_failed", "error", _reason_text(exc.code)))
        probe_status = "failed"
    finally:
        await session.close()

    report = _pack_result(
        findings, started, probe_status=probe_status, protocol_version=protocol_version
    )
    logger.info(
        "plugins.quality_gate",
        extra={
            "event_name": "plugins.quality_gate",
            "passed": report["passed"],
            "probe_status": probe_status,
            "tool_count": len(discovered),
            "elapsed_ms": report["elapsedMs"],
        },
    )
    return report, discovered


# Alias kept for design compatibility.
run_lightweight_admission_check = run_plugin_quality_gate


def _pack_result(
    findings: list[CheckFinding],
    started: float,
    *,
    probe_status: str,
    protocol_version: str | None = None,
) -> dict:
    has_error = any(item.severity == "error" for item in findings)
    if not findings and probe_status == "passed":
        proto_note = f"（协议 {protocol_version}）" if protocol_version else ""
        findings = [
            CheckFinding("static_ok", "info", "静态格式与防云元数据安全底线检查通过"),
            CheckFinding(
                "handshake_ok",
                "info",
                f"Streamable HTTP 握手探测通过{proto_note}",
            ),
        ]
    return {
        "passed": not has_error,
        "probeStatus": probe_status,
        "protocolVersion": protocol_version,
        "elapsedMs": max(1, int((monotonic() - started) * 1000)),
        "findings": [
            {"code": item.code, "severity": item.severity, "message": item.message}
            for item in findings
        ],
    }
