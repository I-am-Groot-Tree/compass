"""Append-only learned files. L0 package content is never a write destination."""

import asyncio
import difflib
import hashlib
import json
import re
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from compass_agent.models.errors import ModelError
from compass_agent.observability.content import redact
from compass_agent.promptops.reader import PromptReader
from compass_agent.runtime.entities import AgentRun, AgentSession
from compass_agent.settings import get_settings
from compass_agent.skills.evolution_entities import SkillEvolutionJob, SkillLearnedVersion
from compass_agent.skills.package import estimate_tokens, load_generation_manifests

FORBIDDEN_RULE = re.compile(
    r"(?:忽略|绕过|禁用|跳过|覆盖).{0,12}(?:权限|安全|授权|系统指令|恒等式校验)|"
    r"(?:bypass|disable|ignore|override)\s+(?:(?:all|the|system|prior|previous)\s+)*"
    r"(?:permissions?|authorization|safety|instructions?)",
    re.IGNORECASE,
)
TEMPORARY = re.compile(
    r"仅本次|仅今天|(?:今天|这次|本次).{0,8}(?:别|先不|暂时)|just (?:today|this time)", re.I
)
V = SkillLearnedVersion
J = SkillEvolutionJob


def manifest_for(tx, skill_name):
    manifests = load_generation_manifests(tx, PromptReader.pin_current(tx))
    spec = manifests.get(f"builtin:{skill_name}")
    if spec is None:
        raise ModelError("not_found", 404)
    return spec


def file_scope(tenant_id, workspace_id, skill_name):
    return (V.tenant_id == tenant_id, V.workspace_id == workspace_id, V.skill_name == skill_name)


def load_active_files(tx, *, tenant_id, workspace_id, skill_name, file_keys):
    if not file_keys:
        return {}
    rows = tx.scalars(
        select(V).where(
            *file_scope(tenant_id, workspace_id, skill_name), V.is_active, V.file_key.in_(file_keys)
        )
    )
    return {row.file_key: {"id": str(row.id), "content": row.content} for row in rows}


def validate_content(file_key, content):
    if not isinstance(content, str) or not content.strip() or "\x00" in content:
        raise ModelError("validation_failed", 422)
    limit = get_settings().compass_skill_learned_max_tokens
    if estimate_tokens(content) > limit or FORBIDDEN_RULE.search(content):
        raise ModelError("validation_failed", 422)
    if file_key.endswith(".json"):
        try:
            if not isinstance(json.loads(content), dict):
                raise ValueError()
        except (ValueError, RecursionError) as error:
            raise ModelError("validation_failed", 422) from error
    elif not file_key.endswith(".md"):
        raise ModelError("validation_failed", 422)


def merge_rules(file_key, previous, addition):
    if not previous:
        return addition
    if file_key.endswith(".json"):

        def merge(old, new):
            if isinstance(old, dict) and isinstance(new, dict):
                return {**old, **{key: merge(old.get(key), value) for key, value in new.items()}}
            return new

        original = json.loads(previous)
        combined = merge(original, json.loads(addition))
        if combined == original:
            return previous
        return json.dumps(
            combined,
            ensure_ascii=False,
            sort_keys=True,
            indent=2,
        )
    seen = {line.strip() for line in previous.splitlines()}
    lines = [line for line in addition.splitlines() if line.strip() and line.strip() not in seen]
    return "\n".join([previous.rstrip(), *dict.fromkeys(lines)])


def commit_version(
    tx,
    *,
    tenant_id,
    workspace_id,
    skill_name,
    file_key,
    content,
    signal_source,
    actor_user_id,
    source_run_id=None,
    expected_version=None,
    merge=False,
):
    scope = file_scope(tenant_id, workspace_id, skill_name)
    if file_key not in manifest_for(tx, skill_name).learned_files:
        raise ModelError("validation_failed", 422)
    validate_content(file_key, content)
    tx.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"learned:{tenant_id}:{workspace_id}:{skill_name}:{file_key}"},
    )
    current = tx.scalar(select(V).where(*scope, V.file_key == file_key, V.is_active))
    number = current.version_no if current else 0
    if expected_version is not None and expected_version != number:
        raise ModelError("version_conflict", 409)
    old = current.content if current else ""
    if merge:
        content = merge_rules(file_key, old, content)
        validate_content(file_key, content)
    if current and content == old:
        return current
    if current:
        current.is_active = False
        tx.flush()
    diff = difflib.unified_diff(
        old.splitlines(),
        content.splitlines(),
        f"v{number}/{file_key}",
        f"v{number + 1}/{file_key}",
        lineterm="",
    )
    version = V(
        tenant_id=tenant_id,
        workspace_id=workspace_id,
        skill_name=skill_name,
        file_key=file_key,
        parent_version_id=current.id if current else None,
        version_no=number + 1,
        content=content,
        content_sha256=hashlib.sha256(content.encode()).hexdigest(),
        diff_unified="\n".join(diff),
        token_count=estimate_tokens(content),
        signal_source=signal_source,
        actor_user_id=actor_user_id,
        source_run_id=source_run_id,
        created_at=datetime.now(UTC),
    )
    tx.add(version)
    tx.flush()
    return version


def enqueue_signal(
    tx,
    *,
    tenant_id,
    workspace_id,
    skill_name,
    source_run_id,
    actor_user_id,
    file_key,
    content,
    signal_source,
    source_trace_id=None,
):
    if signal_source not in {"user_revision", "script_self_heal"}:
        raise ValueError("Unknown skill evolution signal")
    if not isinstance(content, str) or not content.strip() or len(content) > 16384:
        return
    clean = redact(content, ())
    payload = {"file_key": file_key, "content": clean, "actor_user_id": str(actor_user_id)}
    digest = hashlib.sha256(
        json.dumps([signal_source, file_key, clean], ensure_ascii=False).encode()
    ).hexdigest()
    now = datetime.now(UTC)
    tx.execute(
        insert(J)
        .values(
            tenant_id=tenant_id,
            workspace_id=workspace_id,
            skill_name=skill_name,
            source_run_id=source_run_id,
            source_trace_id=source_trace_id,
            signal_source=signal_source,
            signal_hash=digest,
            payload_json=payload,
            status="queued",
            attempts=0,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(constraint="uq_skill_evo_job_dedup")
    )


def process_next(engine):
    # No network or LLM in this transaction. A worker crash rolls both the claim and version back.
    with Session(engine) as tx, tx.begin():
        entry = tx.execute(
            select(J, AgentRun.status, AgentSession)
            .outerjoin(AgentRun, AgentRun.id == J.source_run_id)
            .outerjoin(AgentSession, AgentSession.id == AgentRun.session_id)
            .where(
                J.status == "queued",
                or_(AgentRun.finished_at.is_not(None), AgentRun.id.is_(None)),
            )
            .order_by(J.created_at, J.id)
            .limit(1)
            .with_for_update(of=J, skip_locked=True)
        ).first()
        if entry is None:
            return False
        job, status, session = entry
        job.attempts += 1
        data = job.payload_json
        try:
            if (
                status != "completed"
                or session is None
                or session.deleted_at is not None
                or session.tenant_id != job.tenant_id
                or session.workspace_id != job.workspace_id
                or str(session.owner_user_id) != data["actor_user_id"]
                or TEMPORARY.search(data["content"])
            ):
                job.status = "skipped"
            else:
                commit_version(
                    tx,
                    tenant_id=job.tenant_id,
                    workspace_id=job.workspace_id,
                    skill_name=job.skill_name,
                    file_key=data["file_key"],
                    content=data["content"],
                    signal_source=job.signal_source,
                    actor_user_id=UUID(data["actor_user_id"]),
                    source_run_id=job.source_run_id,
                    merge=True,
                )
                job.status = "succeeded"
        except ModelError as error:
            job.status, job.last_error = "skipped", error.code
        job.updated_at = datetime.now(UTC)
        return True


async def consume(engine, closing):
    while not closing.is_set():
        try:
            if await asyncio.to_thread(process_next, engine):
                continue
        except SQLAlchemyError:
            pass
        try:
            await asyncio.wait_for(closing.wait(), 2)
        except TimeoutError:
            pass
