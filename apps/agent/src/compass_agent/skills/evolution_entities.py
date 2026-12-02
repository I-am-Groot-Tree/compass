"""Workspace-scoped versions and durable signals for approved skill overlays."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from compass_agent.database import Base


class SkillLearnedVersion(Base):
    __tablename__ = "skill_learned_version"
    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "workspace_id",
            "skill_name",
            "file_key",
            "version_no",
            name="uq_skill_learned_ver",
        ),
        Index(
            "uq_skill_learned_active",
            "tenant_id",
            "workspace_id",
            "skill_name",
            "file_key",
            unique=True,
            postgresql_where=text("is_active"),
            sqlite_where=text("is_active"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    workspace_id: Mapped[UUID] = mapped_column(Uuid)
    skill_name: Mapped[str] = mapped_column(String(64))
    file_key: Mapped[str] = mapped_column(String(64))
    version_no: Mapped[int] = mapped_column(Integer)
    parent_version_id: Mapped[UUID | None] = mapped_column(Uuid)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("false"))
    content: Mapped[str] = mapped_column(Text)
    content_sha256: Mapped[str] = mapped_column(String(64))
    token_count: Mapped[int] = mapped_column(Integer)
    diff_unified: Mapped[str] = mapped_column(Text)
    signal_source: Mapped[str] = mapped_column(String(24))
    source_run_id: Mapped[UUID | None] = mapped_column(Uuid)
    actor_user_id: Mapped[UUID | None] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SkillEvolutionJob(Base):
    __tablename__ = "skill_evolution_job"
    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "workspace_id",
            "skill_name",
            "source_run_id",
            "signal_hash",
            name="uq_skill_evo_job_dedup",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    tenant_id: Mapped[UUID] = mapped_column(Uuid)
    workspace_id: Mapped[UUID] = mapped_column(Uuid)
    skill_name: Mapped[str] = mapped_column(String(64))
    source_run_id: Mapped[UUID] = mapped_column(Uuid)
    source_trace_id: Mapped[str | None] = mapped_column(String(64))
    signal_source: Mapped[str] = mapped_column(String(24))
    signal_hash: Mapped[str] = mapped_column(String(64))
    payload_json: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), "postgresql"))
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(Integer, server_default="0")
    lease_owner: Mapped[str | None] = mapped_column(String(64))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
