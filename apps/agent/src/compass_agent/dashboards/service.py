"""Transactions behind preview, publication, asset discovery and refresh."""

import logging
from datetime import UTC, date, datetime, timedelta
from uuid import uuid5

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import defer

from compass_agent.dashboards.entities import (
    DashboardAsset,
    DashboardPoint,
    ReportAsset,
)
from compass_agent.dashboards.query_service import (
    query_data,
    store_points,
    store_snapshot,
    visible_period,
)
from compass_agent.dashboards.replay import UnboundRefreshWindow
from compass_agent.dashboards.sources import current_sources, fetch_rows
from compass_agent.models.errors import ModelError
from compass_agent.schemas import DashboardQuery, DashboardSpec

logger = logging.getLogger(__name__)


def save_draft(tx, *, run, owner, skill_name, skill_version, learned_version_id, bundle, sources):
    """Persist a validated, trusted script output and its server-recorded query plans together."""
    from compass_agent.runtime.private_state import digest

    now = datetime.now(UTC)
    tenant, workspace, user = owner
    prune_expired_drafts(tx, now, tenant, workspace)
    spec = DashboardSpec.model_validate(bundle["spec_json"]).model_dump(mode="json")
    datasets = {}
    for key, b in bundle["bindings_json"]["datasets"].items():
        source = sources.get(b["source_query_id"])
        if not source or source.get("query", {}).get("kind") not in {"sql_query", "metric_query"}:
            raise ValueError("dataset lacks a replayable authorized query")
        datasets[key] = {**b, "source": source}
    if not datasets or any(card["dataset_id"] not in datasets for card in spec["cards"]):
        raise ValueError("dashboard card references an unknown dataset")
    # A resumed identical tool call returns its original draft.
    draft_id = uuid5(run.id, "dashboard:" + digest([bundle, sources, str(learned_version_id)]))
    report_id = uuid5(draft_id, "report") if bundle.get("report_markdown") else None
    # Retries from distinct workers may present the same source bundle concurrently.
    tx.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(str(draft_id), 0))))
    if tx.get(DashboardAsset, draft_id) is None:
        asset = DashboardAsset(
            id=draft_id,
            tenant_id=tenant,
            workspace_id=workspace,
            created_by_user_id=user,
            title=bundle["title"][:160],
            category=bundle.get("category", "custom"),
            status="draft",
            spec_json=spec,
            bindings_json={"datasets": datasets},
            summary_json=bundle.get("summary_json", {}),
            validation_warnings_json=bundle.get("warnings", []),
            source_session_id=run.session_id,
            source_run_id=run.id,
            skill_name=skill_name,
            skill_version=skill_version,
            learned_version_id=learned_version_id,
            refreshed_at=now,
            created_at=now,
            updated_at=now,
            expires_at=now + timedelta(days=7),
        )
        tx.add(asset)
        tx.flush()
        for key, binding in datasets.items():
            if binding["kind"] == "timeseries_cube":
                store_points(
                    tx,
                    draft_id,
                    key,
                    [p for p in bundle.get("points", []) if p["dataset_id"] == key],
                    now,
                )
            else:
                for snap in bundle.get("snapshots", []):
                    if snap["dataset_id"] == key:
                        store_snapshot(
                            tx,
                            draft_id,
                            key,
                            date.fromisoformat(snap["as_of_date"]),
                            snap["schema"],
                            snap["rows"],
                            now,
                        )
        if report_id:
            text = bundle["report_markdown"]
            tx.add(
                ReportAsset(
                    id=report_id,
                    tenant_id=tenant,
                    workspace_id=workspace,
                    dashboard_id=draft_id,
                    status="draft",
                    title=(bundle.get("report_title") or asset.title + " · 复盘报告")[:160],
                    excerpt=text[:300],
                    markdown_body=text,
                    source_session_id=run.session_id,
                    source_run_id=run.id,
                    learned_version_id=learned_version_id,
                    created_by_user_id=user,
                    created_at=now,
                    updated_at=now,
                )
            )
    return {
        "draftId": str(draft_id),
        "deliveryFormat": "dashboard",
        "reportId": str(report_id) if report_id else None,
        "title": bundle["title"],
        "warnings": bundle.get("warnings", []),
    }


class DashboardAssets:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def scope(context):
        return (
            DashboardAsset.tenant_id == context.scope.tenant_id,
            DashboardAsset.workspace_id == context.scope.workspace_id,
        )

    def asset(self, tx, context, asset_id, *, lock=False):
        query = select(DashboardAsset).where(
            *self.scope(context),
            DashboardAsset.id == asset_id,
            or_(
                DashboardAsset.status == "published",
                (DashboardAsset.status == "draft")
                & (DashboardAsset.created_by_user_id == context.actor_user_id)
                & (DashboardAsset.expires_at > datetime.now(UTC)),
            ),
        )
        asset = tx.scalar(query.with_for_update() if lock else query)
        if not asset:
            raise ModelError("not_found", 404)
        return asset

    def item(self, tx, context, asset, *, detail=False):
        visible = current_sources(self.store, tx, context, asset)
        full = set(asset.bindings_json["datasets"]) == visible
        report_id = (
            tx.scalar(
                select(ReportAsset.id).where(
                    ReportAsset.dashboard_id == asset.id, ReportAsset.status == asset.status
                )
            )
            if full
            else None
        )
        item = dict(
            id=asset.id,
            title=asset.title if full else "部分数据受限的看板",
            category=asset.category,
            status=asset.status,
            summary_json=asset.summary_json if full else {},
            refresh_health=asset.refresh_health,
            source_session_id=asset.source_session_id,
            source_run_id=asset.source_run_id,
            published_at=asset.published_at,
            refreshed_at=asset.refreshed_at,
            report_id=report_id,
        )
        if detail:
            spec = asset.spec_json
            if not full:
                # Inline annotations, commentary and warnings can contain values for hidden inputs.
                spec = {
                    "spec_version": "1.0",
                    "filters": list(
                        dict.fromkeys(
                            dim
                            for key in asset.bindings_json["datasets"]
                            if key in visible
                            for dim in asset.bindings_json["datasets"][key]["dimensions"]
                        )
                    ),
                    "cards": [
                        c
                        if c["dataset_id"] in visible
                        else {k: c[k] for k in ("type", "dataset_id", "card_id")}
                        for c in spec["cards"]
                    ],
                }
            period = visible_period(tx, asset, visible)
            if period:
                spec = {**spec, "date_range": period.model_dump(mode="json")}
            item.update(
                spec_json=spec, validation_warnings=asset.validation_warnings_json if full else []
            )
        return item

    def listing(self, tx, context, *, status, category, source_run_id):
        predicates = [*self.scope(context), DashboardAsset.status == status]
        if status == "draft":
            predicates.extend(
                [
                    DashboardAsset.created_by_user_id == context.actor_user_id,
                    DashboardAsset.expires_at > datetime.now(UTC),
                ]
            )
        if category:
            predicates.append(DashboardAsset.category == category)
        if source_run_id:
            predicates.append(DashboardAsset.source_run_id == source_run_id)
        query = (
            select(DashboardAsset)
            .options(
                defer(DashboardAsset.spec_json), defer(DashboardAsset.validation_warnings_json)
            )
            .where(*predicates)
            .order_by(DashboardAsset.created_at.desc(), DashboardAsset.id.desc())
        )
        return {"items": [self.item(tx, context, asset) for asset in tx.scalars(query)]}

    def publish(self, tx, context, command):
        from compass_agent.scheduler.asset_targets import create_refresh_schedule

        asset = self.asset(tx, context, command.draft_id, lock=True)
        if asset.created_by_user_id != context.actor_user_id:
            raise ModelError("forbidden", 403)
        if current_sources(self.store, tx, context, asset) != set(asset.bindings_json["datasets"]):
            raise ModelError("source_access_denied", 403)
        if asset.status == "draft":
            now = datetime.now(UTC)
            asset.title = command.title or asset.title
            asset.category = command.category or asset.category
            asset.status, asset.published_at, asset.expires_at, asset.updated_at = (
                "published",
                now,
                None,
                now,
            )
            if command.include_report:
                report = tx.scalar(select(ReportAsset).where(ReportAsset.dashboard_id == asset.id))
                if report:
                    report.status, report.published_at, report.updated_at = "published", now, now
            tx.flush()
            if command.daily_refresh:
                create_refresh_schedule(tx, self.store, context, asset.id, asset.title)
            tx.flush()
        return self.item(tx, context, asset, detail=True)

    def query(self, tx, context, asset_id, command):
        asset = self.asset(tx, context, asset_id)
        return query_data(tx, asset, command, current_sources(self.store, tx, context, asset))

    def refresh(self, tx, context, asset_id, start, end):
        asset = self.asset(tx, context, asset_id, lock=True)
        if asset.status != "published":
            raise ModelError("proposal_conflict", 409)
        visible = current_sources(self.store, tx, context, asset)
        now = datetime.now(UTC)
        succeeded, failed = [], []
        reasons = {}
        for key, binding in asset.bindings_json["datasets"].items():
            try:
                if key not in visible:
                    raise ModelError("source_access_denied", 403)
                with tx.begin_nested():
                    rows, witness = fetch_rows(
                        self.store,
                        context,
                        asset,
                        binding,
                        start if binding["kind"] == "timeseries_cube" else end,
                        end,
                    )
                    if binding["kind"] == "timeseries_cube":
                        points = [
                            {
                                "stat_date": row[binding["date_column"]],
                                "dims": {d: row[d] for d in binding["dimensions"]},
                                "metrics": {m: row[m] for m in binding["metrics"]},
                            }
                            for row in rows
                        ]
                        scope = (
                            DashboardPoint.dashboard_id == asset.id,
                            DashboardPoint.dataset_id == key,
                        )
                        # Replace the successful window so vanished dimension buckets do not linger.
                        tx.execute(
                            delete(DashboardPoint).where(
                                *scope, DashboardPoint.stat_date.between(start, end)
                            )
                        )
                        store_points(tx, asset.id, key, points, now)
                        latest = (
                            tx.scalar(select(func.max(DashboardPoint.stat_date)).where(*scope))
                            or end
                        )
                        retention = (
                            binding.get("retention_days")
                            or self.store.source_settings.compass_dashboard_default_retention_days
                        )
                        tx.execute(
                            delete(DashboardPoint).where(
                                *scope,
                                DashboardPoint.stat_date
                                < max(latest, end) - timedelta(days=retention - 1),
                            )
                        )
                    else:
                        store_snapshot(
                            tx, asset.id, key, end, list(rows[0]) if rows else [], rows, now
                        )
                    # Keep the authorization evidence in the same transaction as its observations.
                    binding = {**binding, "source": {**binding["source"], "witness": witness}}
                    asset.bindings_json = {
                        "datasets": {**asset.bindings_json["datasets"], key: binding}
                    }
                succeeded.append(key)
            except Exception as exc:
                # Failed savepoints leave the previous day's complete observations available.
                logger.warning(
                    "dashboard.dataset.refresh_failed dashboard=%s dataset=%s", asset.id, key
                )
                reasons[key] = (
                    str(exc)
                    if isinstance(exc, UnboundRefreshWindow)
                    else "请检查该数据集的当前授权、查询字段和统计日期，再重新刷新。"
                )
                failed.append(key)
        asset.refresh_health = (
            ("partial_failed" if succeeded else "refresh_failed") if failed else "healthy"
        )
        if succeeded:
            totals = query_data(tx, asset, DashboardQuery(grain="total"), visible)["datasets"]
            asset.summary_json = {k: v["totals"] for k, v in totals.items() if v["totals"]}
            asset.refreshed_at = now
        asset.updated_at = now
        return {
            "dashboard_id": asset.id,
            "health": asset.refresh_health,
            "succeeded": succeeded,
            "failed": failed,
            "failure_reasons": reasons,
        }


def prune_expired_drafts(tx, now, tenant, workspace):
    tx.execute(
        delete(DashboardAsset).where(
            DashboardAsset.status == "draft",
            DashboardAsset.expires_at <= now,
            DashboardAsset.tenant_id == tenant,
            DashboardAsset.workspace_id == workspace,
        )
    )
