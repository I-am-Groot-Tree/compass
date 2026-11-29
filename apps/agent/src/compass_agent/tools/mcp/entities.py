"""Agent-owned personal MCP configuration; secrets never leave the repository port."""

from uuid import UUID

from sqlalchemy import (
    JSON,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from compass_agent.database import Base

NULLABLE_DOCUMENT = JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql")


class McpConnection(Base):
    __tablename__ = "mcp_connection"
    __table_args__ = (
        CheckConstraint("revision > 0", name="ck_mcp_revision"),
        CheckConstraint("transport = 'streamable_http'", name="ck_mcp_transport"),
        CheckConstraint("auth_type IN ('none', 'bearer')", name="ck_mcp_auth_type"),
        CheckConstraint("max_inflight BETWEEN 1 AND 2", name="ck_mcp_inflight"),
        CheckConstraint("source IN ('catalog', 'custom')", name="ck_mcp_source"),
        CheckConstraint(
            "loading_mode IN ('deferred', 'always_load', 'auto')", name="ck_mcp_loading_mode"
        ),
        CheckConstraint(
            "check_status IN ('unverified', 'passed', 'failed')", name="ck_mcp_check_status"
        ),
        UniqueConstraint(
            "tenant_id", "workspace_id", "actor_user_id", "name", name="uq_mcp_owner_name"
        ),
        Index("ix_mcp_owner", "tenant_id", "workspace_id", "actor_user_id"),
        Index(
            "ix_mcp_connection_catalog",
            "catalog_item_id",
            postgresql_where=text("catalog_item_id IS NOT NULL"),
            sqlite_where=text("catalog_item_id IS NOT NULL"),
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True)
    tenant_id: Mapped[UUID]
    workspace_id: Mapped[UUID]
    actor_user_id: Mapped[UUID]
    catalog_item_id: Mapped[UUID | None] = mapped_column(
        Uuid,
        ForeignKey(
            "plugin_catalog_item.id",
            ondelete="SET NULL",
            name="fk_mcp_connection_catalog_item",
        ),
        nullable=True,
        default=None,
    )
    source: Mapped[str] = mapped_column(String(24), default="custom")
    loading_mode: Mapped[str] = mapped_column(String(16), default="deferred")
    check_status: Mapped[str] = mapped_column(String(16), default="unverified")
    last_check_json: Mapped[dict | None] = mapped_column(
        NULLABLE_DOCUMENT, nullable=True, default=None
    )
    revision: Mapped[int]
    name: Mapped[str] = mapped_column(String(80))
    transport: Mapped[str] = mapped_column(String(24))
    auth_type: Mapped[str] = mapped_column(String(12))
    endpoint: Mapped[str] = mapped_column(String(2048))
    token_ciphertext: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool]
    required: Mapped[bool]
    max_inflight: Mapped[int]
    tools: Mapped[dict] = mapped_column(JSON)
