"""Fenced delivery of a daily dashboard increment in the schedule owner's scope."""

from dataclasses import dataclass
from datetime import date, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select

from compass_agent.models.errors import ModelError
from compass_agent.scheduler.cron import Cron
from compass_agent.scheduler.entities import AgentSchedule, AgentScheduleTrigger, RuntimeControl
from compass_agent.scheduler.repository import exhausted, verify_delivery
from compass_agent.scheduler.service import clear_delivery
from compass_agent.schemas import ScheduleInput, TriggerAdmission


@dataclass(frozen=True)
class RefreshTarget:
    asset_id: UUID
    day: date


def require_target(tx, store, context, asset_id):
    from compass_agent.dashboards.service import DashboardAssets
    from compass_agent.dashboards.sources import current_sources

    if context.scope.kind != "tenant":
        raise ModelError("forbidden", 403)
    asset = DashboardAssets(store).asset(tx, context, asset_id)
    if asset.status != "published":
        raise ModelError("not_found", 404)
    if current_sources(store, tx, context, asset) != set(asset.bindings_json["datasets"]):
        raise ModelError("source_access_denied", 403)
    return asset


def report_sources(asset):
    """Freeze source locators for the reporting Run. It retrieves values with its own tools."""
    from compass_agent.tools.builtin.database_query import parse_read_sql

    locators = []
    for binding in asset.bindings_json["datasets"].values():
        plan = binding["source"]["query"]
        if plan["kind"] == "sql_query":
            _, relations = parse_read_sql(plan["sql"])
            locators.extend(str(name) for name in sorted(relations))
        elif plan["kind"] == "metric_query":
            locators.append(str(plan["asset_id"]))
    return list(dict.fromkeys(locators))[:32]


def report_question(asset_id, locators, question):
    # Freeze the exact submitted prompt so edits or retries keep their original command identity.
    context = f"关联看板：{asset_id}。请用当前授权重新取数。"
    if locators:
        context += "数据源：" + "、".join(locators)[:1100] + "。"
    header = context + "按用户指定的范围、格式和篇幅交付本期结果。\n\n"
    return header[: 8000 - len(question)] + question


def create_refresh_schedule(
    tx, store, context, asset_id, title, timezone="Asia/Shanghai", cron="0 6 * * *"
):
    """Caller holds the asset row lock. Publication and its default plan commit together."""
    existing = tx.scalar(
        select(AgentSchedule.id)
        .where(
            AgentSchedule.target_asset_id == asset_id,
            AgentSchedule.target_kind == "asset_refresh",
            AgentSchedule.owner_user_id == context.actor_user_id,
            AgentSchedule.status != "deleted",
        )
        .limit(1)
    )
    if existing:
        return existing
    identifier = uuid4()
    now = store.scheduler.clock(tx)
    payload = ScheduleInput.model_validate(
        {
            "targetAssetId": asset_id,
            "question": f"更新《{title}》的每日看板数据。",
            "selection": {"mode": "auto"},
        }
    ).model_dump(by_alias=True, mode="json")
    tx.add(
        AgentSchedule(
            id=identifier,
            tenant_id=context.scope.tenant_id,
            workspace_id=context.scope.workspace_id,
            owner_user_id=context.actor_user_id,
            target_asset_kind="dashboard",
            target_asset_id=asset_id,
            target_kind="asset_refresh",
            name=f"每日刷新 · {title}"[:120],
            cron=cron,
            timezone=timezone,
            input_ciphertext=store.private.seal(identifier, "schedule", payload),
            status="enabled",
            revision=1,
            next_fire_at=Cron.parse(cron, timezone).nearest(now),
            created_at=now,
            updated_at=now,
        )
    )
    tx.flush()
    return identifier


def target_for(payload, trigger, plan):
    asset_id = payload.get("targetAssetId")
    mode = payload.get("refreshMode", "data_only")
    if asset_id and mode == "data_only":
        day = trigger.scheduled_at.astimezone(
            ZoneInfo(payload.get("scheduleTimezone", plan.timezone))
        ).date() - timedelta(days=1)
        return RefreshTarget(UUID(str(asset_id)), day)
    return None


def deliver_refresh(store, trigger_id, token, context, target, *, reconciliation=False):
    from compass_agent.dashboards.service import DashboardAssets

    with store.transaction() as tx:
        trigger = tx.get(AgentScheduleTrigger, trigger_id, with_for_update=True)
        if trigger is None:
            raise ModelError("schedule_trigger_not_found", 404)
        if trigger.asset_refresh_id:
            return TriggerAdmission(outcome="accepted", assetRefreshId=trigger.asset_refresh_id)
        # The trigger lock fences competing deliveries through the data write and its receipt.
        # Leave the independent Scheduler role row available for heartbeat during source queries.
        from compass_agent.runtime.deployment import require_internal_mode

        require_internal_mode(tx)
        role = tx.get(RuntimeControl, "scheduler")
        now = verify_delivery(
            tx, role, trigger, token, "reconcile_pending" if reconciliation else "dispatching"
        )
        if reconciliation:
            from compass_agent.scheduler.admission import PERMANENT

            closed = exhausted(trigger, now) or trigger.reason_code in PERMANENT
            clear_delivery(trigger)
            trigger.delivery_status = "delivery_failed" if closed else "retry_wait"
            trigger.next_attempt_at = None if closed else now
            return TriggerAdmission(outcome="closed" if closed else "ready")
        if trigger.delivery_deadline_at <= now:
            raise ModelError("scheduler_delivery_stale", 409)
        result = DashboardAssets(store).refresh(
            tx, context, target.asset_id, target.day, target.day
        )
        role = tx.get(RuntimeControl, "scheduler", populate_existing=True)
        finished = verify_delivery(tx, role, trigger, token, "dispatching")
        if finished >= trigger.delivery_deadline_at:
            raise ModelError("scheduler_delivery_stale", 409)
        health = result["health"]
        clear_delivery(trigger)
        trigger.asset_refresh_id = trigger_id
        trigger.delivery_status, trigger.accepted_at = "submitted", now
        trigger.observed_at = trigger.finished_at = finished
        trigger.reason_code = None if health == "healthy" else health
        trigger.observed_run_status = "completed" if health == "healthy" else "failed"
        return TriggerAdmission(outcome="accepted", assetRefreshId=trigger_id)
