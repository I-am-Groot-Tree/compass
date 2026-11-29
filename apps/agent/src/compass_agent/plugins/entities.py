"""Agent/main marketplace catalog entities (Feature 969, Lesson 28)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import JSON, CheckConstraint, DateTime, Index, Integer, String, Text, Uuid, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from compass_agent.database import Base

DOCUMENT = JSON().with_variant(JSONB, "postgresql")
NULLABLE_DOCUMENT = JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")


class PluginCatalogItem(Base):
    __tablename__ = "plugin_catalog_item"
    __table_args__ = (
        CheckConstraint("slug ~ '^[a-z][a-z0-9_]{2,39}$'", name="ck_plugin_cat_slug").ddl_if(
            dialect="postgresql"
        ),
        CheckConstraint("asset_type IN ('mcp_remote')", name="ck_plugin_cat_asset_type"),
        CheckConstraint("source IN ('builtin_preset', 'submitted')", name="ck_plugin_cat_source"),
        CheckConstraint(
            "visibility IN ('tenant_private', 'platform_public')", name="ck_plugin_cat_visibility"
        ),
        CheckConstraint("auth_type IN ('none', 'bearer')", name="ck_plugin_cat_auth"),
        CheckConstraint(
            "status IN ('draft', 'pending_review', 'published', 'disabled')",
            name="ck_plugin_cat_status",
        ),
        CheckConstraint("revision >= 1", name="ck_plugin_cat_revision"),
        Index(
            "uq_plugin_catalog_public_slug",
            "slug",
            unique=True,
            postgresql_where=text("visibility = 'platform_public'"),
            sqlite_where=text("visibility = 'platform_public'"),
        ),
        Index(
            "uq_plugin_catalog_tenant_slug",
            "owner_tenant_id",
            "slug",
            unique=True,
            postgresql_where=text("visibility = 'tenant_private'"),
            sqlite_where=text("visibility = 'tenant_private'"),
        ),
        Index("ix_plugin_catalog_status_vis", "status", "visibility", "updated_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    slug: Mapped[str] = mapped_column(String(40))
    asset_type: Mapped[str] = mapped_column(String(24), default="mcp_remote")
    source: Mapped[str] = mapped_column(String(24), default="submitted")
    visibility: Mapped[str] = mapped_column(String(24), default="tenant_private")
    owner_tenant_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    name: Mapped[str] = mapped_column(String(80))
    summary: Mapped[str] = mapped_column(String(300))
    endpoint: Mapped[str] = mapped_column(String(2048))
    auth_type: Mapped[str] = mapped_column(String(12), default="bearer")
    status: Mapped[str] = mapped_column(String(24), default="draft")
    discovered_tools_json: Mapped[list] = mapped_column(DOCUMENT, default=list)
    last_check_json: Mapped[dict | None] = mapped_column(NULLABLE_DOCUMENT, nullable=True)
    review_comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_by_user_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    reviewed_by_user_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC)
    )
