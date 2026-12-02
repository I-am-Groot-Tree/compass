"""Authenticated administration of a workspace's learned skill files."""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from compass_agent.api.models import require, trusted_context
from compass_agent.database import get_session
from compass_agent.models.errors import ModelError
from compass_agent.schemas import (
    SkillLearnedEdit,
    SkillLearnedPage,
    SkillLearnedRollback,
    SkillLearnedView,
    SkillScriptPage,
    SkillScriptView,
    TrustedContext,
)
from compass_agent.skills.evolution import commit_version, file_scope, manifest_for
from compass_agent.skills.evolution_entities import SkillLearnedVersion as V

router = APIRouter(prefix="/internal/v1/skills", tags=["skill-governance"])
Context = Annotated[TrustedContext, Depends(trusted_context)]
Database = Annotated[Session, Depends(get_session)]


def workspace(context, *, write=False):
    require(
        context,
        {"plugin_learned_admin"} if write else {"plugin_use", "plugin_learned_admin"},
        "tenant",
    )
    return {"tenant_id": context.scope.tenant_id, "workspace_id": context.scope.workspace_id}


@router.get("/{name}/scripts", response_model=SkillScriptPage)
def list_scripts(name: str, context: Context, db: Database):
    workspace(context)
    spec = manifest_for(db, name)
    return SkillScriptPage(
        items=[
            SkillScriptView(name=key, source=spec.files_by_relpath["scripts/" + key])
            for key in sorted(spec.scripts)
        ]
    )


@router.get("/{name}/learned", response_model=SkillLearnedPage)
def list_versions(name: str, context: Context, db: Database):
    scope = workspace(context)
    manifest_for(db, name)
    rows = db.scalars(
        select(V)
        .where(*file_scope(**scope, skill_name=name))
        .order_by(V.file_key, V.version_no.desc())
    )
    return SkillLearnedPage(
        items=[SkillLearnedView.model_validate(row, from_attributes=True) for row in rows]
    )


@router.put("/{name}/learned", response_model=SkillLearnedView)
def edit_file(name: str, command: SkillLearnedEdit, context: Context, db: Database):
    scope = workspace(context, write=True)
    with db.begin():
        item = commit_version(
            db,
            tenant_id=scope["tenant_id"],
            workspace_id=scope["workspace_id"],
            skill_name=name,
            **command.model_dump(),
            actor_user_id=context.actor_user_id,
            signal_source="admin_edit",
        )
        return SkillLearnedView.model_validate(item, from_attributes=True)


@router.post("/{name}/learned/rollback", response_model=SkillLearnedView)
def rollback_file(name: str, command: SkillLearnedRollback, context: Context, db: Database):
    scope = workspace(context, write=True)
    with db.begin():
        selected = db.scalar(
            select(V).where(*file_scope(**scope, skill_name=name), V.id == command.version_id)
        )
        if selected is None:
            raise ModelError("not_found", 404)
        item = commit_version(
            db,
            tenant_id=scope["tenant_id"],
            workspace_id=scope["workspace_id"],
            skill_name=name,
            file_key=selected.file_key,
            content=selected.content,
            expected_version=command.expected_version,
            actor_user_id=context.actor_user_id,
            signal_source="admin_rollback",
        )
        return SkillLearnedView.model_validate(item, from_attributes=True)
