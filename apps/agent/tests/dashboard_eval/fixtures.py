"""Persist the lifecycle and ownership used by the evolution worker in evaluations."""

from datetime import UTC, datetime
from uuid import uuid4

from compass_agent.runtime.entities import AgentRun, AgentSession


def saved_run(tx, context, status="completed"):
    now = datetime.now(UTC)
    session = AgentSession(
        id=uuid4(),
        tenant_id=context.scope.tenant_id,
        workspace_id=context.scope.workspace_id,
        owner_user_id=context.actor_user_id,
        title="看板评测",
        created_at=now,
        updated_at=now,
    )
    tx.add(session)
    tx.flush()
    run = AgentRun(
        id=uuid4(),
        session_id=session.id,
        request_id=uuid4(),
        ordinal=1,
        status=status,
        config_snapshot={},
        public_view={},
        created_at=now,
        finished_at=now if status in ("completed", "failed", "canceled") else None,
    )
    tx.add(run)
    tx.flush()
    return run.id
