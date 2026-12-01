"""Tenant/workspace-scoped built-in skill catalog endpoint for `/` slash menu."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from compass_agent.api.models import require, trusted_context
from compass_agent.context_runtime.profiles import ASSEMBLY, scope_profile
from compass_agent.data_connections.entities import DataConnection
from compass_agent.database import get_engine
from compass_agent.promptops.catalog import bundled
from compass_agent.promptops.reader import PromptReader
from compass_agent.schemas import (
    AvailableSkillItem,
    AvailableSkillList,
    ModelErrorResponse,
    TenantScope,
    TrustedContext,
)
from compass_agent.semantic.client import enabled as semantic_enabled
from compass_agent.skills.package import (
    SkillManifest,
    build_skill_manifests,
    load_generation_manifests,
)
from compass_agent.skills.runtime import resolve_eligible_skills

router = APIRouter(
    prefix="/v1/analysis",
    tags=["analysis"],
    responses={s: {"model": ModelErrorResponse} for s in (401, 403, 422, 503)},
)

Context = Annotated[TrustedContext, Depends(trusted_context)]


def _load_active_or_bundled_manifests(engine) -> dict[str, SkillManifest]:
    try:
        with Session(engine) as tx:
            gen = PromptReader.pin_current(tx)
            manifests = load_generation_manifests(tx, gen)
            if manifests:
                return manifests
    except Exception:
        pass
    bundled_skills = {k: v for k, v in bundled().items() if k.startswith("skills/")}
    manifests, _ = build_skill_manifests(bundled_skills)
    return manifests


def _workspace_has_data_source(engine, scope: TenantScope, settings) -> bool:
    if semantic_enabled(settings, scope.workspace_id):
        return True
    try:
        with Session(engine) as tx:
            conn_id = tx.scalar(
                select(DataConnection.id)
                .where(
                    DataConnection.tenant_id == scope.tenant_id,
                    DataConnection.workspace_id == scope.workspace_id,
                )
                .limit(1)
            )
            if conn_id is not None:
                return True
    except Exception:
        pass
    return False


@router.get("/skills", response_model=AvailableSkillList)
async def list_available_skills(request: Request, context: Context) -> AvailableSkillList:
    require(context, {"chat"}, "tenant")
    assert isinstance(context.scope, TenantScope)
    tenant_scope = context.scope
    runtime = getattr(request.app.state, "durable_runtime", None)
    settings = getattr(getattr(runtime, "store", None), "source_settings", None)
    if settings is None:
        from compass_agent.settings import get_settings

        settings = get_settings()

    grants: dict[str, object] = {"analysis": True, "model": True}
    scopes_cfg = getattr(settings, "compass_context_scope_profiles", [])
    engine = get_engine()
    if runtime is not None:
        checked = await runtime.access.check(context)
        if isinstance(checked, dict):
            grants = checked
        scopes_cfg = runtime.store.context_scopes
        engine = runtime.store.engine

    profile = scope_profile(context.scope, scopes_cfg)
    if grants.get("analysis") is not True or grants.get("model") is not True:
        return AvailableSkillList(scopeProfile=profile, items=[])

    def _compute() -> AvailableSkillList:
        manifests = _load_active_or_bundled_manifests(engine)
        caps: set[str] = set()
        if grants.get("database_read") is False:
            pass
        elif (
            _workspace_has_data_source(engine, tenant_scope, settings)
            or grants.get("analysis") is True
        ):
            caps.add("database_read")
        resolved = resolve_eligible_skills(
            manifests,
            scope_profile=profile,
            task="data_analysis",
            scene_id="SC-03",
            caller_role="root",
            capability_grants=frozenset(caps),
        )
        ceiling = ASSEMBLY["scopeProfiles"].get(profile, {}).get("toolCeiling")
        ceiling_allowed: set[str] | None = None
        if ceiling:
            ceiling_allowed = set(ceiling.get("base", ())) | set(ceiling.get("withSearch", ()))
            if semantic_enabled(settings, tenant_scope.workspace_id):
                from compass_agent.tools.catalog import TOOLS

                ceiling_allowed.update(
                    t.name
                    for t in TOOLS
                    if t.capability in set(ceiling.get("registryCapabilities", ()))
                )
        items = [
            AvailableSkillItem(
                id=spec.canonical_id,
                slug=spec.slug,
                title=spec.title,
                slashCommand=spec.slash_command,
                summary=spec.description,
                recommendedTools=[
                    t
                    for t in spec.recommended_tools
                    if ceiling_allowed is None or t in ceiling_allowed
                ],
            )
            for spec in resolved.eligible.values()
        ]
        return AvailableSkillList(scopeProfile=profile, items=items)

    return await asyncio.to_thread(_compute)
