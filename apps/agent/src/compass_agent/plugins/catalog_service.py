"""Marketplace catalog 4-state lifecycle, visibility scoping, and governance service."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import and_, or_, select
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from compass_agent.models.errors import ModelError
from compass_agent.plugins.admission import ALLOWED_CATALOG_TRANSITIONS, run_plugin_quality_gate
from compass_agent.plugins.entities import PluginCatalogItem
from compass_agent.schemas import (
    PluginCatalogCreate,
    PluginCatalogItemView,
    PluginCatalogListResponse,
    PluginCatalogReviewInput,
    PluginCatalogSubmitInput,
    PluginCatalogUpdate,
    PluginCheckFindingView,
    PluginCheckInput,
    PluginCheckResult,
    PluginDisableInput,
    PluginDiscoveredToolSummary,
    PluginMarketplaceItemView,
    PluginMarketplaceResponse,
    TrustedContext,
)
from compass_agent.tools.mcp.client import EndpointPolicy
from compass_agent.tools.mcp.entities import McpConnection

logger = logging.getLogger("compass_agent.api.plugins")


def _tenant_scope(context: TrustedContext) -> tuple[UUID, UUID, UUID]:
    if context.scope.kind != "tenant":
        raise ModelError("forbidden", 403)
    return context.scope.tenant_id, context.scope.workspace_id, context.actor_user_id


class PluginCatalogService:
    def __init__(self, engine: Engine):
        self.engine = engine

    @staticmethod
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

    @staticmethod
    def _tool_summaries(raw: list | None) -> list[PluginDiscoveredToolSummary]:
        if not raw:
            return []
        items: list[PluginDiscoveredToolSummary] = []
        for item in raw:
            if not isinstance(item, dict) or not item.get("name"):
                continue
            raw_schema = item.get("inputSchema")
            schema_dict = raw_schema if isinstance(raw_schema, dict) else {"type": "object"}
            items.append(
                PluginDiscoveredToolSummary(
                    name=str(item.get("name", "")),
                    description=str(item.get("description", ""))[:300],
                    inputSchema=schema_dict,
                )
            )
        return items

    @classmethod
    def _item_view(cls, row: PluginCatalogItem) -> PluginCatalogItemView:
        source = "builtin_preset" if row.source == "builtin_preset" else "submitted"
        vis = "platform_public" if row.visibility == "platform_public" else "tenant_private"
        auth = "none" if row.auth_type == "none" else "bearer"
        status = (
            "published"
            if row.status == "published"
            else "pending_review"
            if row.status == "pending_review"
            else "disabled"
            if row.status == "disabled"
            else "draft"
        )
        return PluginCatalogItemView(
            id=row.id,
            slug=row.slug,
            assetType="mcp_remote",
            source=source,
            visibility=vis,
            ownerTenantId=row.owner_tenant_id,
            name=row.name,
            summary=row.summary,
            endpoint=row.endpoint,
            authType=auth,
            status=status,
            discoveredTools=cls._tool_summaries(row.discovered_tools_json),
            lastCheck=cls._check_view(row.last_check_json),
            reviewComment=row.review_comment,
            revision=row.revision,
            createdByUserId=row.created_by_user_id,
            reviewedByUserId=row.reviewed_by_user_id,
            createdAt=row.created_at,
            updatedAt=row.updated_at,
        )

    def list_marketplace(self, context: TrustedContext) -> PluginMarketplaceResponse:
        tenant_id, workspace_id, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session:
            catalog_rows = list(
                session.scalars(
                    select(PluginCatalogItem)
                    .where(
                        PluginCatalogItem.status == "published",
                        or_(
                            PluginCatalogItem.visibility == "platform_public",
                            and_(
                                PluginCatalogItem.visibility == "tenant_private",
                                PluginCatalogItem.owner_tenant_id == tenant_id,
                            ),
                        ),
                    )
                    .order_by(
                        PluginCatalogItem.source.asc(),
                        PluginCatalogItem.updated_at.desc(),
                        PluginCatalogItem.id.asc(),
                    )
                )
            )
            personal = {
                conn.catalog_item_id: conn
                for conn in session.scalars(
                    select(McpConnection).where(
                        McpConnection.tenant_id == tenant_id,
                        McpConnection.workspace_id == workspace_id,
                        McpConnection.actor_user_id == actor_user_id,
                        McpConnection.catalog_item_id.is_not(None),
                    )
                )
                if conn.catalog_item_id is not None
            }
            items = []
            for row in catalog_rows:
                conn = personal.get(row.id)
                conn_mode = (
                    "always_load"
                    if conn and conn.loading_mode == "always_load"
                    else "auto"
                    if conn and conn.loading_mode == "auto"
                    else "deferred"
                    if conn
                    else None
                )
                items.append(
                    PluginMarketplaceItemView(
                        id=row.id,
                        slug=row.slug,
                        assetType="mcp_remote",
                        source="builtin_preset" if row.source == "builtin_preset" else "submitted",
                        visibility=(
                            "platform_public"
                            if row.visibility == "platform_public"
                            else "tenant_private"
                        ),
                        ownerTenantId=row.owner_tenant_id,
                        name=row.name,
                        summary=row.summary,
                        endpoint=row.endpoint,
                        authType="none" if row.auth_type == "none" else "bearer",
                        discoveredTools=self._tool_summaries(row.discovered_tools_json),
                        revision=row.revision,
                        updatedAt=row.updated_at,
                        connectedConnectionId=conn.id if conn else None,
                        connectedEnabled=conn.enabled if conn else False,
                        connectedLoadingMode=conn_mode,
                    )
                )
            return PluginMarketplaceResponse(items=items)

    def list_catalog(
        self, context: TrustedContext, *, is_reviewer: bool = False, is_platform_admin: bool = False
    ) -> PluginCatalogListResponse:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session:
            filters = [
                and_(
                    PluginCatalogItem.created_by_user_id == actor_user_id,
                    or_(
                        PluginCatalogItem.owner_tenant_id == tenant_id,
                        PluginCatalogItem.owner_tenant_id.is_(None),
                    ),
                )
            ]
            if is_platform_admin:
                filters.append(
                    or_(
                        PluginCatalogItem.visibility == "platform_public",
                        PluginCatalogItem.owner_tenant_id == tenant_id,
                    )
                )
            elif is_reviewer:
                filters.append(
                    and_(
                        PluginCatalogItem.visibility == "tenant_private",
                        PluginCatalogItem.owner_tenant_id == tenant_id,
                        PluginCatalogItem.status.in_(("pending_review", "published", "disabled")),
                    )
                )
            rows = list(
                session.scalars(
                    select(PluginCatalogItem)
                    .where(or_(*filters))
                    .order_by(PluginCatalogItem.updated_at.desc(), PluginCatalogItem.id.asc())
                )
            )
            return PluginCatalogListResponse(items=[self._item_view(r) for r in rows])

    def create_draft(
        self, context: TrustedContext, payload: PluginCatalogCreate
    ) -> PluginCatalogItemView:
        tenant_id, workspace_id, actor_user_id = _tenant_scope(context)
        now = datetime.now(UTC)
        discovered: list = []
        last_check: dict | None = None
        try:
            with Session(self.engine) as session, session.begin():
                if payload.from_connection_id is not None:
                    conn = session.scalar(
                        select(McpConnection).where(
                            McpConnection.id == payload.from_connection_id,
                            McpConnection.tenant_id == tenant_id,
                            McpConnection.workspace_id == workspace_id,
                            McpConnection.actor_user_id == actor_user_id,
                        )
                    )
                    if conn is None or conn.source != "custom" or conn.check_status != "passed":
                        raise ModelError("validation_failed")
                    if conn.endpoint == payload.endpoint and conn.auth_type == payload.auth_type:
                        last_check = conn.last_check_json
                        discovered = list((conn.last_check_json or {}).get("discoveredTools", []))
                row = PluginCatalogItem(
                    id=uuid4(),
                    slug=payload.slug,
                    asset_type="mcp_remote",
                    source="submitted",
                    visibility=payload.visibility,
                    owner_tenant_id=tenant_id if payload.visibility == "tenant_private" else None,
                    name=payload.name.strip(),
                    summary=payload.summary.strip(),
                    endpoint=payload.endpoint.strip(),
                    auth_type=payload.auth_type,
                    status="draft",
                    discovered_tools_json=discovered,
                    last_check_json=last_check,
                    review_comment=None,
                    revision=1,
                    created_by_user_id=actor_user_id,
                    reviewed_by_user_id=None,
                    created_at=now,
                    updated_at=now,
                )
                session.add(row)
                session.flush()
                return self._item_view(row)
        except IntegrityError:
            raise ModelError("alias_conflict", 409) from None

    def update_draft(
        self,
        context: TrustedContext,
        item_id: UUID,
        payload: PluginCatalogUpdate,
        *,
        is_reviewer: bool = False,
    ) -> PluginCatalogItemView:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session, session.begin():
            row = session.scalar(
                select(PluginCatalogItem).where(PluginCatalogItem.id == item_id).with_for_update()
            )
            if row is None or row.source == "builtin_preset":
                raise ModelError("not_found", 404)
            if row.owner_tenant_id not in {None, tenant_id}:
                raise ModelError("forbidden", 403)
            if row.created_by_user_id != actor_user_id and not is_reviewer:
                raise ModelError("forbidden", 403)
            if row.status != "draft":
                raise ModelError("validation_failed")
            if row.revision != payload.revision:
                raise ModelError("version_conflict", 409)
            connection_changed = (
                row.endpoint != payload.endpoint.strip() or row.auth_type != payload.auth_type
            )
            row.name = payload.name.strip()
            row.summary = payload.summary.strip()
            row.endpoint = payload.endpoint.strip()
            row.auth_type = payload.auth_type
            row.visibility = payload.visibility
            row.owner_tenant_id = tenant_id if payload.visibility == "tenant_private" else None
            if connection_changed:
                row.last_check_json = None
                row.discovered_tools_json = []
            row.revision += 1
            row.updated_at = datetime.now(UTC)
            session.flush()
            return self._item_view(row)

    async def run_check(
        self,
        context: TrustedContext,
        item_id: UUID,
        payload: PluginCheckInput,
        policy: EndpointPolicy,
        *,
        is_reviewer: bool = False,
    ) -> PluginCatalogItemView:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session:
            row = session.get(PluginCatalogItem, item_id)
            if row is None:
                raise ModelError("not_found", 404)
            if row.owner_tenant_id not in {None, tenant_id}:
                raise ModelError("forbidden", 403)
            if row.created_by_user_id != actor_user_id and not is_reviewer:
                raise ModelError("forbidden", 403)
            endpoint, auth_type = row.endpoint, row.auth_type

        token = payload.token.get_secret_value() if payload.token else ""
        report, discovered = await run_plugin_quality_gate(
            endpoint=endpoint,
            auth_type=auth_type,
            ephemeral_token=token,
            policy=policy,
            allow_deferred_auth=True,
        )
        with Session(self.engine) as session, session.begin():
            row = session.scalar(
                select(PluginCatalogItem).where(PluginCatalogItem.id == item_id).with_for_update()
            )
            if row is None:
                raise ModelError("not_found", 404)
            row.last_check_json = report
            if discovered:
                row.discovered_tools_json = discovered
            row.revision += 1
            row.updated_at = datetime.now(UTC)
            session.flush()
            return self._item_view(row)

    def submit_for_review(
        self, context: TrustedContext, item_id: UUID, payload: PluginCatalogSubmitInput
    ) -> PluginCatalogItemView:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session, session.begin():
            row = session.scalar(
                select(PluginCatalogItem).where(PluginCatalogItem.id == item_id).with_for_update()
            )
            if row is None or row.source == "builtin_preset":
                raise ModelError("not_found", 404)
            if (
                row.owner_tenant_id not in {None, tenant_id}
                or row.created_by_user_id != actor_user_id
            ):
                raise ModelError("forbidden", 403)
            if row.revision != payload.revision:
                raise ModelError("version_conflict", 409)
            if "pending_review" not in ALLOWED_CATALOG_TRANSITIONS.get(row.status, frozenset()):
                raise ModelError("validation_failed")
            if not row.last_check_json or not row.last_check_json.get("passed"):
                raise ModelError("validation_failed")
            row.status = "pending_review"
            row.revision += 1
            row.updated_at = datetime.now(UTC)
            session.flush()
            logger.info(
                "plugins.catalog.transition",
                extra={
                    "event_name": "plugins.catalog.transition",
                    "item_id": str(row.id),
                    "target_status": "pending_review",
                },
            )
            return self._item_view(row)

    def review(
        self,
        context: TrustedContext,
        item_id: UUID,
        payload: PluginCatalogReviewInput,
        *,
        is_platform_admin: bool,
    ) -> PluginCatalogItemView:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session, session.begin():
            row = session.scalar(
                select(PluginCatalogItem).where(PluginCatalogItem.id == item_id).with_for_update()
            )
            if row is None:
                raise ModelError("not_found", 404)
            if row.visibility == "platform_public" and not is_platform_admin:
                raise ModelError("forbidden", 403)
            if (
                row.visibility == "tenant_private"
                and row.owner_tenant_id != tenant_id
                and not is_platform_admin
            ):
                raise ModelError("forbidden", 403)
            if row.revision != payload.revision:
                raise ModelError("version_conflict", 409)
            target = "published" if payload.decision in {"approve", "restore"} else "draft"
            if target not in ALLOWED_CATALOG_TRANSITIONS.get(row.status, frozenset()):
                raise ModelError("validation_failed")
            row.status = target
            row.review_comment = (payload.comment or "").strip() or None
            row.reviewed_by_user_id = actor_user_id
            row.revision += 1
            row.updated_at = datetime.now(UTC)
            session.flush()
            logger.info(
                "plugins.catalog.transition",
                extra={
                    "event_name": "plugins.catalog.transition",
                    "item_id": str(row.id),
                    "target_status": target,
                },
            )
            return self._item_view(row)

    def disable(
        self,
        context: TrustedContext,
        item_id: UUID,
        payload: PluginDisableInput,
        *,
        is_platform_admin: bool,
    ) -> PluginCatalogItemView:
        tenant_id, _, actor_user_id = _tenant_scope(context)
        with Session(self.engine) as session, session.begin():
            row = session.scalar(
                select(PluginCatalogItem).where(PluginCatalogItem.id == item_id).with_for_update()
            )
            if row is None:
                raise ModelError("not_found", 404)
            if row.visibility == "platform_public" and not is_platform_admin:
                raise ModelError("forbidden", 403)
            if (
                row.visibility == "tenant_private"
                and row.owner_tenant_id != tenant_id
                and not is_platform_admin
            ):
                raise ModelError("forbidden", 403)
            if row.revision != payload.revision:
                raise ModelError("version_conflict", 409)
            if "disabled" not in ALLOWED_CATALOG_TRANSITIONS.get(row.status, frozenset()):
                raise ModelError("validation_failed")
            row.status = "disabled"
            row.review_comment = payload.reason.strip()
            row.reviewed_by_user_id = actor_user_id
            row.revision += 1
            row.updated_at = datetime.now(UTC)
            session.flush()
            logger.info(
                "plugins.catalog.transition",
                extra={
                    "event_name": "plugins.catalog.transition",
                    "item_id": str(row.id),
                    "target_status": "disabled",
                },
            )
            return self._item_view(row)
