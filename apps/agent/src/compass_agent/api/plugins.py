"""Lightweight plugin marketplace, personal MCP connection quality-gate, and probe API."""

from __future__ import annotations

import logging
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Response
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from compass_agent.api.models import Context, require
from compass_agent.database import get_engine
from compass_agent.models.errors import ModelError
from compass_agent.models.secrets import SecretStore
from compass_agent.plugins.admission import run_plugin_quality_gate
from compass_agent.plugins.catalog_service import PluginCatalogService
from compass_agent.plugins.entities import PluginCatalogItem
from compass_agent.schemas import (
    McpToolSelection,
    ModelErrorResponse,
    PluginCatalogCreate,
    PluginCatalogItemView,
    PluginCatalogListResponse,
    PluginCatalogReviewInput,
    PluginCatalogSubmitInput,
    PluginCatalogUpdate,
    PluginCheckFindingView,
    PluginCheckInput,
    PluginCheckResult,
    PluginConnectionDeleteInput,
    PluginConnectionListResponse,
    PluginConnectionPatchInput,
    PluginConnectionProbeInput,
    PluginConnectionProbeResponse,
    PluginConnectionSaveInput,
    PluginConnectionToolView,
    PluginConnectionView,
    PluginDisableInput,
    PluginDiscoveredToolSummary,
    PluginMarketplaceResponse,
    PluginToolSearchStatsView,
    TrustedContext,
)
from compass_agent.settings import get_settings
from compass_agent.tools.mcp.client import EndpointPolicy
from compass_agent.tools.mcp.entities import McpConnection
from compass_agent.tools.mcp.repository import (
    MAX_CONNECTIONS_PER_OWNER,
    McpRepository,
    Owner,
    owner_key,
)

logger = logging.getLogger("compass_agent.api.plugins")

router = APIRouter(
    prefix="/v1/plugins",
    tags=["plugins"],
    responses={s: {"model": ModelErrorResponse} for s in (401, 403, 404, 409, 422, 503)},
)

PLUGIN_USE_PURPOSES = {"plugin_use", "plugin_review", "plugin_review_platform"}
PLUGIN_REVIEW_PURPOSES = {"plugin_review", "plugin_review_platform"}


def plugin_user_context(context: Context) -> TrustedContext:
    require(context, PLUGIN_USE_PURPOSES, "tenant")
    return context


def plugin_reviewer_context(context: Context) -> TrustedContext:
    require(context, PLUGIN_REVIEW_PURPOSES, "tenant")
    return context


def catalog_service() -> PluginCatalogService:
    return PluginCatalogService(get_engine())


def endpoint_policy() -> EndpointPolicy:
    settings = get_settings()
    return EndpointPolicy(
        settings.compass_mcp_allowed_origins,
        settings.compass_mcp_local_fixture_origins,
        enforce_allowlist=settings.compass_mcp_enforce_allowlist,
        allow_private_network=settings.compass_mcp_allow_private_network,
    )


PluginUser = Annotated[TrustedContext, Depends(plugin_user_context)]
PluginReviewer = Annotated[TrustedContext, Depends(plugin_reviewer_context)]
CatalogSvc = Annotated[PluginCatalogService, Depends(catalog_service)]


def _check_view(raw: dict | None) -> PluginCheckResult | None:
    if not raw:
        return None
    return PluginCheckResult(
        passed=bool(raw.get("passed")),
        probeStatus=raw.get("probeStatus", "failed"),
        protocolVersion=raw.get("protocolVersion"),
        elapsedMs=int(raw.get("elapsedMs", 0)),
        findings=[
            PluginCheckFindingView(
                code=str(f.get("code", "check")),
                severity=f.get("severity", "info"),
                message=str(f.get("message", "")),
            )
            for f in raw.get("findings", [])
            if isinstance(f, dict)
        ],
    )


def _connection_view(
    row: McpConnection, catalog_row: PluginCatalogItem | None = None
) -> PluginConnectionView:
    raw_tools = row.tools or {}
    selected = raw_tools.get("selected_tools", "all")
    policies = {
        p["name"]: p
        for p in raw_tools.get("tool_policies", [])
        if isinstance(p, dict) and p.get("name")
    }
    discovered_raw = list((row.last_check_json or {}).get("discoveredTools", []))
    if not discovered_raw and catalog_row is not None:
        discovered_raw = list(catalog_row.discovered_tools_json or [])
    if not discovered_raw:
        discovered_raw = [{"name": name, "description": "", "inputSchema": {}} for name in policies]

    selected_set = None if selected == "all" else set(selected)
    tool_views: list[PluginConnectionToolView] = []
    for item in discovered_raw:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        t_name = str(item["name"])
        pol = policies.get(t_name, {})
        effect = pol.get("effect", "read_only")
        if effect not in {"read_only", "external_write", "unknown"}:
            effect = "read_only"
        approval = pol.get("approval", "required" if effect == "external_write" else "none")
        if approval not in {"none", "required"}:
            approval = "none"
        raw_schema = item.get("inputSchema")
        schema_dict = raw_schema if isinstance(raw_schema, dict) else {"type": "object"}
        tool_views.append(
            PluginConnectionToolView(
                name=t_name,
                description=str(item.get("description", ""))[:300],
                effect=effect,
                approval=approval,
                enabled=True if selected_set is None else t_name in selected_set,
                inputSchema=schema_dict,
            )
        )

    sync_warning = (row.last_check_json or {}).get("lastSyncWarning")
    loading_mode = (
        row.loading_mode if row.loading_mode in {"deferred", "always_load", "auto"} else "deferred"
    )
    check_status = (
        row.check_status if row.check_status in {"unverified", "passed", "failed"} else "passed"
    )
    return PluginConnectionView(
        id=row.id,
        revision=row.revision,
        catalogItemId=row.catalog_item_id,
        catalogDisabled=bool(catalog_row and catalog_row.status == "disabled"),
        source="catalog" if row.source == "catalog" else "custom",
        name=row.name,
        endpoint=row.endpoint,
        authType="bearer" if row.auth_type == "bearer" else "none",
        hasToken=bool(row.token_ciphertext),
        enabled=row.enabled,
        loadingMode=loading_mode,  # type: ignore[arg-type]
        checkStatus=check_status,  # type: ignore[arg-type]
        lastCheck=_check_view(row.last_check_json),
        lastSyncWarning=str(sync_warning) if sync_warning else None,
        selectedTools="all" if selected == "all" else [str(s) for s in selected],
        tools=tool_views,
    )


def _compute_tool_search_stats(items: list[PluginConnectionView]) -> PluginToolSearchStatsView:
    settings = get_settings()
    global_mode = settings.compass_tool_search_mode
    eager_limit = settings.compass_tool_search_eager_limit

    active_conns = [
        c for c in items if c.enabled and not c.catalog_disabled and c.check_status != "failed"
    ]
    always_load = 0
    forced_deferred = 0
    auto_tools = 0
    for conn in active_conns:
        enabled_count = sum(1 for t in conn.tools if t.enabled) or (
            1 if conn.selected_tools == "all" else len(conn.selected_tools)
        )
        if global_mode == "off" or conn.loading_mode == "always_load":
            always_load += enabled_count
        elif conn.loading_mode == "deferred" or global_mode == "always":
            forced_deferred += enabled_count
        else:
            auto_tools += enabled_count

    if auto_tools > 0 and (always_load + auto_tools) <= eager_limit:
        eager_total = always_load + auto_tools
        deferred_total = forced_deferred
    else:
        eager_total = always_load
        deferred_total = forced_deferred + auto_tools

    total_ext = eager_total + deferred_total
    ts_active = deferred_total > 0
    full_tokens = total_ext * 420
    init_tokens = eager_total * 420 + (260 + len(active_conns) * 20 if ts_active else 0)
    saved_pct = (
        max(0, min(99, round(((full_tokens - init_tokens) / full_tokens) * 100)))
        if ts_active and full_tokens > init_tokens
        else 0
    )
    return PluginToolSearchStatsView(
        enabledConnectionCount=len(active_conns),
        totalExternalTools=total_ext,
        eagerTools=eager_total,
        deferredTools=deferred_total,
        toolSearchActive=ts_active,
        estimatedFullTokens=full_tokens,
        estimatedInitialTokens=init_tokens,
        estimatedSavedPercent=saved_pct,
    )


def _normalize_policies(
    discovered: list[dict],
    selected_tools: str | list[str],
    explicit_policies: list[McpToolSelection],
) -> list[dict]:
    by_name = {p.name: p.model_dump() for p in explicit_policies}
    names: list[str] = []
    for item in discovered:
        if isinstance(item, dict) and item.get("name"):
            names.append(str(item["name"]))
    if isinstance(selected_tools, list):
        for name in selected_tools:
            if name not in names:
                names.append(name)
    for name in by_name:
        if name not in names:
            names.append(name)
    result = []
    for name in names:
        if name in by_name:
            result.append(by_name[name])
        else:
            # Read-only default for verified tools so users can invoke without friction;
            # users or admins can mark write tools external_write -> required HITL.
            result.append({"name": name, "effect": "read_only", "approval": "none"})
    return result


@router.get("/marketplace", response_model=PluginMarketplaceResponse)
def get_marketplace(context: PluginUser, svc: CatalogSvc):
    return svc.list_marketplace(context)


@router.get("/connections", response_model=PluginConnectionListResponse)
def list_plugin_connections(context: PluginUser):
    owner = owner_key(context)
    with Session(get_engine()) as session:
        rows = list(
            session.execute(
                select(McpConnection, PluginCatalogItem)
                .outerjoin(PluginCatalogItem, McpConnection.catalog_item_id == PluginCatalogItem.id)
                .where(
                    McpConnection.tenant_id == owner[0],
                    McpConnection.workspace_id == owner[1],
                    McpConnection.actor_user_id == owner[2],
                )
                .order_by(McpConnection.id)
            ).all()
        )
        items = [_connection_view(conn, cat) for conn, cat in rows]
        return PluginConnectionListResponse(
            items=items, toolSearchStats=_compute_tool_search_stats(items)
        )


@router.post("/connections/probe", response_model=PluginConnectionProbeResponse)
async def probe_plugin_connection(context: PluginUser, payload: PluginConnectionProbeInput):
    owner = owner_key(context)
    settings = get_settings()
    secrets = SecretStore(settings.compass_model_encryption_key)
    policy = endpoint_policy()

    saved_selected: str | list[str] = "all"
    if payload.connection_id is not None:
        with Session(get_engine()) as session:
            row = session.scalar(
                select(McpConnection).where(
                    McpConnection.id == payload.connection_id,
                    McpConnection.tenant_id == owner[0],
                    McpConnection.workspace_id == owner[1],
                    McpConnection.actor_user_id == owner[2],
                )
            )
            if row is None:
                raise ModelError("not_found", 404)
            endpoint = payload.endpoint.strip() if payload.endpoint else row.endpoint
            auth_type = payload.auth_type if payload.endpoint else row.auth_type
            saved_selected = (row.tools or {}).get("selected_tools", "all")
            if payload.token is not None:
                token = payload.token.get_secret_value()
            elif row.token_ciphertext and endpoint == row.endpoint:
                token = secrets.open(row.token_ciphertext, McpRepository.purpose(owner, row.id))[
                    "token"
                ]
            else:
                token = ""
    else:
        if not payload.endpoint:
            raise ModelError("validation_failed")
        endpoint = payload.endpoint.strip()
        auth_type = payload.auth_type
        token = payload.token.get_secret_value() if payload.token else ""

    report, discovered = await run_plugin_quality_gate(
        endpoint=endpoint,
        auth_type=auth_type,
        ephemeral_token=token,
        policy=policy,
        allow_deferred_auth=False,
    )
    sync_warning: str | None = None
    if isinstance(saved_selected, list) and discovered:
        remote_names = {str(t["name"]) for t in discovered}
        missing = [n for n in saved_selected if n not in remote_names]
        if missing:
            joined = ", ".join(missing[:3])
            sync_warning = f"远端工具清单已变更（原已选 {joined} 不再存在），请复核勾选并保存。"

    if payload.connection_id is not None and not payload.endpoint and payload.token is None:
        with Session(get_engine()) as session, session.begin():
            row = session.scalar(
                select(McpConnection)
                .where(
                    McpConnection.id == payload.connection_id,
                    McpConnection.tenant_id == owner[0],
                    McpConnection.workspace_id == owner[1],
                    McpConnection.actor_user_id == owner[2],
                )
                .with_for_update()
            )
            if row is not None:
                row.check_status = "passed" if report["passed"] else "failed"
                if not report["passed"]:
                    row.enabled = False
                row.last_check_json = {
                    **report,
                    "discoveredTools": discovered,
                    **({"lastSyncWarning": sync_warning} if sync_warning else {}),
                }
                row.revision += 1

    tool_summaries: list[PluginDiscoveredToolSummary] = []
    for t in discovered:
        raw_schema = t.get("inputSchema")
        schema_dict = raw_schema if isinstance(raw_schema, dict) else {"type": "object"}
        tool_summaries.append(
            PluginDiscoveredToolSummary(
                name=str(t["name"]),
                description=str(t.get("description", ""))[:300],
                inputSchema=schema_dict,
            )
        )
    return PluginConnectionProbeResponse(
        check=_check_view(report)
        or PluginCheckResult(passed=False, probeStatus="failed", elapsedMs=1),
        tools=tool_summaries,
        lastSyncWarning=sync_warning,
    )


@router.post("/connections", response_model=PluginConnectionView, status_code=201)
async def create_plugin_connection(context: PluginUser, payload: PluginConnectionSaveInput):
    owner: Owner = owner_key(context)
    settings = get_settings()
    secrets = SecretStore(settings.compass_model_encryption_key)
    policy = endpoint_policy()

    catalog_row: PluginCatalogItem | None = None
    if payload.catalog_item_id is not None:
        with Session(get_engine()) as session:
            catalog_row = session.get(PluginCatalogItem, payload.catalog_item_id)
            if catalog_row is None or catalog_row.status != "published":
                raise ModelError("not_found", 404)
            if (
                catalog_row.visibility == "tenant_private"
                and catalog_row.owner_tenant_id != owner[0]
            ):
                raise ModelError("forbidden", 403)
            endpoint = catalog_row.endpoint
            auth_type = catalog_row.auth_type
            source = "catalog"
    else:
        if not payload.endpoint.strip():
            raise ModelError("validation_failed")
        endpoint = payload.endpoint.strip()
        auth_type = payload.auth_type
        source = "custom"

    raw_token = payload.token.get_secret_value() if payload.token is not None else ""
    if raw_token and (len(raw_token.encode()) > 8192 or any(ord(c) < 32 for c in raw_token)):
        raise ModelError("validation_failed")

    # Unified quality gate (R2-P0-2): connections must pass automated check before enabling.
    report, discovered = await run_plugin_quality_gate(
        endpoint=endpoint,
        auth_type=auth_type,
        ephemeral_token=raw_token,
        policy=policy,
        allow_deferred_auth=False,
    )
    passed = bool(report["passed"])
    if payload.enabled and not passed:
        raise ModelError("validation_failed", reason_code="plugin_quality_gate_failed")

    if not discovered and catalog_row is not None:
        discovered = list(catalog_row.discovered_tools_json or [])

    selected_tools = payload.selected_tools
    if isinstance(selected_tools, list) and discovered:
        valid_names = {str(t["name"]) for t in discovered}
        selected_tools = [n for n in selected_tools if n in valid_names] or "all"

    policies = _normalize_policies(discovered, selected_tools, payload.tool_policies)

    try:
        with Session(get_engine()) as session, session.begin():
            session.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                {"key": "mcp-owner:" + ":".join(map(str, owner))},
            )
            existing = list(session.scalars(McpRepository.query(owner).with_for_update()))
            if len(existing) >= MAX_CONNECTIONS_PER_OWNER:
                raise ModelError("validation_failed")
            conn_id = uuid4()
            ciphertext = (
                secrets.seal(McpRepository.purpose(owner, conn_id), {"token": raw_token})
                if auth_type == "bearer" and raw_token
                else ""
            )
            row = McpConnection(
                id=conn_id,
                tenant_id=owner[0],
                workspace_id=owner[1],
                actor_user_id=owner[2],
                catalog_item_id=payload.catalog_item_id,
                source=source,
                loading_mode=payload.loading_mode,
                check_status="passed" if passed else "failed",
                last_check_json={**report, "discoveredTools": discovered},
                revision=1,
                name=payload.name.strip(),
                transport="streamable_http",
                auth_type="bearer" if auth_type == "bearer" else "none",
                endpoint=endpoint,
                token_ciphertext=ciphertext,
                enabled=bool(payload.enabled and passed),
                required=False,
                max_inflight=1,
                tools={"selected_tools": selected_tools, "tool_policies": policies},
            )
            session.add(row)
            session.flush()
            cat = (
                session.get(PluginCatalogItem, row.catalog_item_id) if row.catalog_item_id else None
            )
            logger.info(
                "plugins.connection.mutation",
                extra={
                    "event_name": "plugins.connection.mutation",
                    "connection_id": str(row.id),
                    "source": row.source,
                    "loading_mode": row.loading_mode,
                    "check_status": row.check_status,
                },
            )
            return _connection_view(row, cat)
    except IntegrityError:
        raise ModelError("alias_conflict", 409) from None


@router.patch("/connections/{connection_id}", response_model=PluginConnectionView)
async def update_plugin_connection(
    connection_id: UUID, context: PluginUser, payload: PluginConnectionPatchInput
):
    owner = owner_key(context)
    settings = get_settings()
    secrets = SecretStore(settings.compass_model_encryption_key)
    policy = endpoint_policy()

    with Session(get_engine()) as session:
        current = session.scalar(
            McpRepository.query(owner).where(McpConnection.id == connection_id)
        )
        if current is None:
            raise ModelError("not_found", 404)
        if current.revision != payload.revision:
            raise ModelError("version_conflict", 409)
        cat_item = (
            session.get(PluginCatalogItem, current.catalog_item_id)
            if current.catalog_item_id
            else None
        )
        if cat_item is not None and cat_item.status == "disabled" and payload.enabled:
            raise ModelError("validation_failed")
        target_endpoint = (
            current.endpoint
            if current.source == "catalog" or payload.endpoint is None
            else payload.endpoint.strip()
        )
        target_auth = payload.auth_type if payload.auth_type is not None else current.auth_type
        endpoint_changed = target_endpoint != current.endpoint
        auth_changed = target_auth != current.auth_type

        if payload.token is not None:
            effective_token = payload.token.get_secret_value()
            if effective_token and (
                len(effective_token.encode()) > 8192 or any(ord(c) < 32 for c in effective_token)
            ):
                raise ModelError("validation_failed")
        elif endpoint_changed and current.token_ciphertext:
            # Changing endpoint with stored credentials requires re-entering token
            raise ModelError("validation_failed")
        elif current.token_ciphertext and target_auth == "bearer":
            effective_token = secrets.open(
                current.token_ciphertext, McpRepository.purpose(owner, current.id)
            )["token"]
        else:
            effective_token = ""

        needs_recheck = (
            endpoint_changed
            or auth_changed
            or payload.token is not None
            or (payload.enabled is True and current.check_status != "passed")
        )

    new_check_json: dict | None = None
    new_check_status: str | None = None
    discovered_from_gate: list[dict] = []
    if needs_recheck:
        report, discovered_from_gate = await run_plugin_quality_gate(
            endpoint=target_endpoint,
            auth_type=target_auth,
            ephemeral_token=effective_token,
            policy=policy,
            allow_deferred_auth=False,
        )
        new_check_status = "passed" if report["passed"] else "failed"
        new_check_json = {**report, "discoveredTools": discovered_from_gate}
        if not report["passed"] and (
            payload.enabled is True or (payload.enabled is None and current.enabled)
        ):
            raise ModelError("validation_failed", reason_code="plugin_quality_gate_failed")

    try:
        with Session(get_engine()) as session, session.begin():
            row = session.scalar(
                McpRepository.query(owner)
                .where(McpConnection.id == connection_id)
                .with_for_update()
            )
            if row is None:
                raise ModelError("not_found", 404)
            if row.revision != payload.revision:
                raise ModelError("version_conflict", 409)
            if payload.name is not None:
                row.name = payload.name.strip()
            row.endpoint = target_endpoint
            row.auth_type = "bearer" if target_auth == "bearer" else "none"
            if row.auth_type == "none":
                row.token_ciphertext = ""
            elif payload.token is not None:
                tok = payload.token.get_secret_value()
                if tok:
                    row.token_ciphertext = secrets.seal(
                        McpRepository.purpose(owner, row.id), {"token": tok}
                    )
            if payload.loading_mode is not None:
                row.loading_mode = payload.loading_mode
            if new_check_status is not None:
                row.check_status = new_check_status
                row.last_check_json = new_check_json
            if payload.enabled is not None:
                if payload.enabled and row.check_status == "failed":
                    raise ModelError("validation_failed")
                row.enabled = payload.enabled
            elif row.check_status == "failed":
                row.enabled = False

            cur_tools = dict(row.tools or {})
            sel = (
                payload.selected_tools
                if payload.selected_tools is not None
                else cur_tools.get("selected_tools", "all")
            )
            disc = discovered_from_gate or list(
                (row.last_check_json or {}).get("discoveredTools", [])
            )
            pols = (
                _normalize_policies(disc, sel, payload.tool_policies or [])
                if payload.tool_policies is not None or discovered_from_gate
                else cur_tools.get("tool_policies", [])
            )
            row.tools = {"selected_tools": sel, "tool_policies": pols}
            row.revision += 1
            session.flush()
            cat = (
                session.get(PluginCatalogItem, row.catalog_item_id) if row.catalog_item_id else None
            )
            return _connection_view(row, cat)
    except IntegrityError:
        raise ModelError("alias_conflict", 409) from None


@router.delete("/connections/{connection_id}", status_code=204)
def delete_plugin_connection(
    connection_id: UUID, context: PluginUser, payload: PluginConnectionDeleteInput
):
    owner = owner_key(context)
    with Session(get_engine()) as session, session.begin():
        row = session.scalar(
            McpRepository.query(owner).where(McpConnection.id == connection_id).with_for_update()
        )
        if row is None:
            raise ModelError("not_found", 404)
        if row.revision != payload.revision:
            raise ModelError("version_conflict", 409)
        session.execute(delete(McpConnection).where(McpConnection.id == row.id))
    return Response(status_code=204)


@router.get("/catalog", response_model=PluginCatalogListResponse)
def list_catalog_items(context: PluginUser, svc: CatalogSvc):
    return svc.list_catalog(
        context,
        is_reviewer=context.purpose in PLUGIN_REVIEW_PURPOSES,
        is_platform_admin=context.purpose == "plugin_review_platform",
    )


@router.post("/catalog", response_model=PluginCatalogItemView, status_code=201)
def create_catalog_item(context: PluginUser, svc: CatalogSvc, payload: PluginCatalogCreate):
    return svc.create_draft(context, payload)


@router.patch("/catalog/{item_id}", response_model=PluginCatalogItemView)
def update_catalog_item(
    item_id: UUID, context: PluginUser, svc: CatalogSvc, payload: PluginCatalogUpdate
):
    return svc.update_draft(
        context, item_id, payload, is_reviewer=context.purpose in PLUGIN_REVIEW_PURPOSES
    )


@router.post("/catalog/{item_id}/check", response_model=PluginCatalogItemView)
async def check_catalog_item(
    item_id: UUID, context: PluginUser, svc: CatalogSvc, payload: PluginCheckInput
):
    return await svc.run_check(
        context,
        item_id,
        payload,
        endpoint_policy(),
        is_reviewer=context.purpose in PLUGIN_REVIEW_PURPOSES,
    )


@router.post("/catalog/{item_id}/submit", response_model=PluginCatalogItemView)
def submit_catalog_item(
    item_id: UUID, context: PluginUser, svc: CatalogSvc, payload: PluginCatalogSubmitInput
):
    return svc.submit_for_review(context, item_id, payload)


@router.post("/catalog/{item_id}/review", response_model=PluginCatalogItemView)
def review_catalog_item(
    item_id: UUID, context: PluginReviewer, svc: CatalogSvc, payload: PluginCatalogReviewInput
):
    return svc.review(
        context, item_id, payload, is_platform_admin=context.purpose == "plugin_review_platform"
    )


@router.post("/catalog/{item_id}/disable", response_model=PluginCatalogItemView)
def disable_catalog_item(
    item_id: UUID, context: PluginReviewer, svc: CatalogSvc, payload: PluginDisableInput
):
    return svc.disable(
        context, item_id, payload, is_platform_admin=context.purpose == "plugin_review_platform"
    )
