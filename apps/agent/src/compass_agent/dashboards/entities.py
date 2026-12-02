"""Workspace dashboard definitions, daily additive observations and report assets."""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    CHAR,
    JSON,
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from compass_agent.database import Base

JSON_VALUE = JSON().with_variant(JSONB(), "postgresql")


class DashboardAsset(Base):
    __tablename__ = "dashboard_asset"
    __table_args__ = (
        Index(
            "idx_dashboard_asset_scope_cat",
            "tenant_id",
            "workspace_id",
            "category",
            "status",
            "published_at",
        ),
        CheckConstraint(
            "status IN ('draft','published','archived')", name="ck_dashboard_asset_status"
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    tenant_id: Mapped[UUID]
    workspace_id: Mapped[UUID]
    category: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(160))
    spec_json: Mapped[dict] = mapped_column(JSON_VALUE)
    spec_revision: Mapped[int] = mapped_column(server_default="1")
    bindings_json: Mapped[dict] = mapped_column(JSON_VALUE)
    query_revision: Mapped[int] = mapped_column(server_default="1")
    summary_json: Mapped[dict] = mapped_column(JSON_VALUE)
    refresh_health: Mapped[str] = mapped_column(String(24), server_default="healthy")
    validation_warnings_json: Mapped[list] = mapped_column(JSON_VALUE)
    source_session_id: Mapped[UUID]
    source_run_id: Mapped[UUID]
    skill_name: Mapped[str] = mapped_column(String(64))
    skill_version: Mapped[str] = mapped_column(String(32))
    learned_version_id: Mapped[UUID | None]
    created_by_user_id: Mapped[UUID]
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DashboardPoint(Base):
    __tablename__ = "dashboard_dataset_point"
    __table_args__ = (
        UniqueConstraint(
            "dashboard_id", "dataset_id", "stat_date", "dims_hash", name="uq_dashboard_point_key"
        ),
        Index("idx_dashboard_point_range", "dashboard_id", "dataset_id", "stat_date"),
        Index(
            "idx_dashboard_point_dims_gin",
            "dims_json",
            postgresql_using="gin",
            postgresql_ops={"dims_json": "jsonb_path_ops"},
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True)
    dashboard_id: Mapped[UUID] = mapped_column(ForeignKey("dashboard_asset.id", ondelete="CASCADE"))
    dataset_id: Mapped[str] = mapped_column(String(64))
    stat_date: Mapped[date]
    dims_json: Mapped[dict] = mapped_column(JSON_VALUE)
    dims_hash: Mapped[str] = mapped_column(CHAR(32))
    metrics_json: Mapped[dict] = mapped_column(JSON_VALUE)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DashboardSnapshot(Base):
    __tablename__ = "dashboard_dataset_snapshot"
    __table_args__ = (
        UniqueConstraint(
            "dashboard_id", "dataset_id", "as_of_date", name="uq_dashboard_snapshot_key"
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    dashboard_id: Mapped[UUID] = mapped_column(ForeignKey("dashboard_asset.id", ondelete="CASCADE"))
    dataset_id: Mapped[str] = mapped_column(String(64))
    as_of_date: Mapped[date]
    schema_json: Mapped[list] = mapped_column(JSON_VALUE)
    rows_json: Mapped[list] = mapped_column(JSON_VALUE)
    row_count: Mapped[int]
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ReportAsset(Base):
    __tablename__ = "report_asset"
    __table_args__ = (
        Index("idx_report_asset_scope", "tenant_id", "workspace_id", "status", "published_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    tenant_id: Mapped[UUID]
    workspace_id: Mapped[UUID]
    dashboard_id: Mapped[UUID] = mapped_column(ForeignKey("dashboard_asset.id", ondelete="CASCADE"))
    status: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(160))
    excerpt: Mapped[str] = mapped_column(String(300))
    markdown_body: Mapped[str] = mapped_column(Text)
    source_session_id: Mapped[UUID]
    source_run_id: Mapped[UUID]
    learned_version_id: Mapped[UUID | None]
    created_by_user_id: Mapped[UUID]
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
