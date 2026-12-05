"""Enterprise MCP Gateway bridge: OBO signing, policy mapping, L3 HITL sync, and MCP App Ref."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from time import time
from typing import Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

import httpx

from compass_agent.schemas import McpAppRef, ToolApprovalProposal
from compass_agent.tools.contracts import (
    PreparedApproval,
    ToolExecutionContext,
    ToolPolicy,
    ToolRejected,
    json_bytes,
)

GATEWAY_CONNECTION_ID = UUID("31000000-0000-4000-8000-000000000031")
GATEWAY_MCP_AUDIENCE = "compass-mcp-gateway:/mcp"
_SAFE_UI_URI_RE = re.compile(r"^ui://[a-z0-9][a-z0-9_-]{0,63}/[a-z0-9][a-z0-9_./-]{0,95}$")
_SAFE_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
_GATEWAY_ACTOR_SCOPE: ContextVar[dict[str, Any] | None] = ContextVar(
    "gateway_actor_scope", default=None
)


@contextmanager
def gateway_actor_scope(
    *,
    roles: tuple[str, ...] = ("analyst",),
    display_name: str = "Compass User",
    caller_role: Literal["root", "subagent", "scheduler"] = "root",
    run_id: UUID | None = None,
) -> Iterator[None]:
    token = _GATEWAY_ACTOR_SCOPE.set(
        {
            "roles": roles or ("analyst",),
            "display_name": display_name or "Compass User",
            "caller_role": caller_role,
            "run_id": run_id,
        }
    )
    try:
        yield
    finally:
        _GATEWAY_ACTOR_SCOPE.reset(token)


def current_gateway_actor_scope() -> dict[str, Any]:
    return _GATEWAY_ACTOR_SCOPE.get() or {
        "roles": ("analyst",),
        "display_name": "Compass User",
        "caller_role": "root",
        "run_id": None,
    }


def gateway_origin(gateway_url: str) -> str:
    raw = gateway_url.strip().rstrip("/")
    if not raw:
        return ""
    parsed = urlsplit(raw)
    if not parsed.scheme or not parsed.hostname:
        return ""
    origin = f"{parsed.scheme}://{parsed.hostname}"
    if parsed.port and parsed.port != (443 if parsed.scheme == "https" else 80):
        origin += f":{parsed.port}"
    return origin


def gateway_mcp_endpoint(gateway_url: str) -> str:
    base = gateway_url.strip().rstrip("/")
    if not base:
        return ""
    return base if base.endswith("/mcp") else f"{base}/mcp"


def gateway_base_url(gateway_url: str) -> str:
    base = gateway_url.strip().rstrip("/")
    if base.endswith("/mcp"):
        return base[:-4]
    return base


def sign_gateway_obo_token(
    service_secret: str,
    *,
    tenant_id: UUID,
    workspace_id: UUID,
    user_id: UUID,
    actor_label: str = "Compass User",
    roles: list[str] | tuple[str, ...] = ("analyst",),
    caller_role: Literal["root", "subagent", "scheduler"] = "root",
    run_id: UUID | None = None,
    session_id: UUID | None = None,
    ttl_seconds: int = 300,
) -> str:
    if not service_secret:
        raise ValueError("MCP_GATEWAY_SERVICE_SECRET is required")
    now = int(time())
    claims: dict[str, Any] = {
        "iss": "compass-agent",
        "aud": GATEWAY_MCP_AUDIENCE,
        "tenantId": str(tenant_id),
        "workspaceId": str(workspace_id),
        "userId": str(user_id),
        "actorLabel": (actor_label or "Compass User")[:120],
        "roles": list(roles) if roles else ["analyst"],
        "scopes": ["*"],
        "callerRole": caller_role,
        "sourceKind": "compass_run",
        "iat": now,
        "exp": now + ttl_seconds,
    }
    if run_id is not None:
        claims["runId"] = str(run_id)
    if session_id is not None:
        claims["sessionId"] = str(session_id)
    raw = json.dumps(claims, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(
        service_secret.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256
    ).hexdigest()
    return f"cgw_obo_{encoded}.{sig}"


def policy_from_gateway_meta(meta: dict[str, Any] | None) -> ToolPolicy:
    gateway = (meta or {}).get("gateway")
    tier = gateway.get("riskTier") if isinstance(gateway, dict) else None
    if tier == "L1_read_only":
        return ToolPolicy("read_only", "none")
    if tier == "L2_governed_auto":
        return ToolPolicy("local_artifact", "none")
    if tier == "L3_hitl_write":
        return ToolPolicy("external_write", "required")
    return ToolPolicy("unknown", "required")


def extract_gateway_display_meta(
    tool_name: str, meta: dict[str, Any] | None
) -> tuple[str, str, str]:
    gateway = (meta or {}).get("gateway")
    if isinstance(gateway, dict):
        slug = str(gateway.get("serverSlug") or "mcp-gateway").strip()[:64]
        server_name = str(gateway.get("serverName") or slug).strip()[:80]
        remote_name = str(gateway.get("remoteToolName") or tool_name).strip()[:120]
        return slug, server_name, remote_name
    return "mcp-gateway", "企业工具网关", tool_name


def extract_mcp_app_ref(
    call_meta: dict[str, Any] | None,
    tool_meta: dict[str, Any] | None,
    args: dict[str, Any],
) -> dict[str, Any] | None:
    ui = (call_meta or {}).get("ui")
    if not isinstance(ui, dict):
        ui = (tool_meta or {}).get("ui")
    if not isinstance(ui, dict):
        return None
    resource_uri = str(ui.get("resourceUri") or "").strip()
    if not _SAFE_UI_URI_RE.fullmatch(resource_uri):
        return None
    gateway = (call_meta or {}).get("gateway")
    if not isinstance(gateway, dict):
        gateway = (tool_meta or {}).get("gateway")
    slug = str(
        ui.get("serverSlug")
        or (gateway.get("serverSlug") if isinstance(gateway, dict) else "")
        or ""
    ).strip()
    if not _SAFE_SLUG_RE.fullmatch(slug):
        return None
    title = str(ui.get("title") or slug).strip()[:80] or slug
    trace_id_raw = gateway.get("traceId") if isinstance(gateway, dict) else None
    trace_id = str(trace_id_raw)[:64] if isinstance(trace_id_raw, str) and trace_id_raw else None

    bounded_args: dict[str, str | int | float | bool | None] = {}
    for key, val in args.items():
        if len(bounded_args) >= 8:
            break
        k = str(key)[:48]
        if val is None or isinstance(val, bool | int | float):
            bounded_args[k] = val
        elif isinstance(val, str):
            bounded_args[k] = val[:120]

    candidate = McpAppRef.model_validate(
        {
            "resourceUri": resource_uri,
            "serverSlug": slug,
            "title": title,
            "initialArgs": bounded_args,
            "traceId": trace_id,
        }
    )
    dumped = candidate.model_dump(mode="json", by_alias=True, exclude_none=True)
    if len(json_bytes(dumped)) > 960:
        dumped["initialArgs"] = {}
    return dumped


async def prepare_gateway_hitl_approval(
    *,
    gateway_url: str,
    service_secret: str,
    tool_name: str,
    remote_name: str,
    server_slug: str,
    server_name: str,
    schema_digest: str,
    args: dict[str, Any],
    actor_roles: tuple[str, ...],
    context: ToolExecutionContext,
) -> PreparedApproval:
    tenant_id, workspace_id, user_id = context.owner
    base = gateway_base_url(gateway_url)
    idem_seed = f"{context.run_id}:{context.step_id}:{context.call_id}"
    idempotency_key = f"idem_{hashlib.sha256(idem_seed.encode()).hexdigest()[:20]}"
    try:
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            resp = await client.post(
                f"{base}/internal/v1/approvals/propose",
                headers={"Authorization": f"Bearer {service_secret}"},
                json={
                    "subject": {
                        "tenantId": str(tenant_id),
                        "workspaceId": str(workspace_id),
                        "userId": str(user_id),
                        "roles": list(actor_roles) if actor_roles else ["analyst"],
                    },
                    "runId": str(context.run_id),
                    "callId": context.call_id,
                    "serverSlug": server_slug,
                    "remoteToolName": remote_name,
                    "namespacedToolName": tool_name,
                    "arguments": args,
                    "idempotencyKey": idempotency_key,
                },
            )
            if resp.status_code != 200:
                raise ToolRejected("tool_approval_unavailable")
            data = resp.json()
    except ToolRejected:
        raise
    except Exception as exc:
        raise ToolRejected("tool_approval_unavailable") from exc

    gateway_approval_id = str(data.get("approvalId") or "")
    returned_idem = str(data.get("idempotencyKey") or idempotency_key)
    if not gateway_approval_id:
        raise ToolRejected("tool_approval_unavailable")

    summary_line = str(
        data.get("summary") or f"待审批高风险网关操作：{server_name} · {remote_name}"
    )[:400]
    proposal = ToolApprovalProposal(
        proposalId=gateway_approval_id,
        toolName=tool_name,
        toolCallId=context.call_id,
        argumentsDigest=hashlib.sha256(json_bytes(args)).hexdigest(),
        summary=summary_line,
        connectionId=str(GATEWAY_CONNECTION_ID),
        connectionRevision=1,
        schemaHash=schema_digest,
    )
    return PreparedApproval(
        proposal=proposal,
        private={
            "kind": "mcp_gateway_l3",
            "gatewayApprovalId": gateway_approval_id,
            "idempotencyKey": returned_idem,
            "serverSlug": server_slug,
            "remoteToolName": remote_name,
        },
    )


async def sync_gateway_approval_decision(
    *,
    gateway_url: str,
    service_secret: str,
    approval_id: str,
    tenant_id: UUID,
    workspace_id: UUID,
    decision: Literal["approved", "rejected"],
    decider_user_id: UUID,
    decider_roles: list[str] | tuple[str, ...] = ("admin",),
    reason: str | None = None,
) -> None:
    base = gateway_base_url(gateway_url)
    if not base or not service_secret or not approval_id:
        return
    async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
        resp = await client.post(
            f"{base}/internal/v1/approvals/{approval_id}/decide",
            headers={"Authorization": f"Bearer {service_secret}"},
            json={
                "tenantId": str(tenant_id),
                "workspaceId": str(workspace_id),
                "decision": decision,
                "deciderUserId": str(decider_user_id),
                "deciderRoles": list(decider_roles) if decider_roles else ["admin"],
                **({"reason": reason} if reason else {}),
            },
        )
        if decision == "approved" and resp.status_code not in {200, 201}:
            raise ToolRejected("mcp_policy_denied")
