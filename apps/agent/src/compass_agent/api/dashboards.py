"""Internal dashboard API. The trusted BFF applies the caller's product permissions."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Response

from compass_agent.api.models import Context, require
from compass_agent.api.sessions import Runtime
from compass_agent.dashboards import reports
from compass_agent.dashboards.service import DashboardAssets
from compass_agent.schemas import (
    DashboardCategory,
    DashboardDetail,
    DashboardList,
    DashboardPublish,
    DashboardQuery,
    DashboardQueryResult,
    DashboardRefresh,
    DashboardRefreshResult,
    ReportDetail,
    ReportList,
)


def private_response(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    prefix="/internal/v1", tags=["dashboard assets"], dependencies=[Depends(private_response)]
)


@router.get("/dashboards", response_model=DashboardList)
def list_dashboards(
    context: Context,
    runtime: Runtime,
    category: DashboardCategory | None = None,
    status: Literal["published", "draft"] = "published",
    source_run_id: UUID | None = None,
):
    require(context, {"dashboard_read", "dashboard_write"}, "tenant")
    service = DashboardAssets(runtime.store)
    with runtime.store.transaction() as tx:
        return service.listing(
            tx, context, status=status, category=category, source_run_id=source_run_id
        )


@router.post("/dashboards/publish", response_model=DashboardDetail)
def publish_dashboard(command: DashboardPublish, context: Context, runtime: Runtime):
    require(context, {"dashboard_write"}, "tenant")
    with runtime.store.transaction() as tx:
        return DashboardAssets(runtime.store).publish(tx, context, command)


@router.get("/dashboards/{asset_id}", response_model=DashboardDetail)
def dashboard_detail(asset_id: UUID, context: Context, runtime: Runtime):
    require(context, {"dashboard_read", "dashboard_write"}, "tenant")
    service = DashboardAssets(runtime.store)
    with runtime.store.transaction() as tx:
        return service.item(tx, context, service.asset(tx, context, asset_id), detail=True)


@router.post("/dashboards/{asset_id}/query", response_model=DashboardQueryResult)
def query_dashboard(asset_id: UUID, command: DashboardQuery, context: Context, runtime: Runtime):
    require(context, {"dashboard_read", "dashboard_write"}, "tenant")
    with runtime.store.transaction() as tx:
        return DashboardAssets(runtime.store).query(tx, context, asset_id, command)


@router.post("/dashboards/{asset_id}/refresh", response_model=DashboardRefreshResult)
def refresh_dashboard(
    asset_id: UUID, command: DashboardRefresh, context: Context, runtime: Runtime
):
    require(context, {"dashboard_write"}, "tenant")
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    with runtime.store.transaction() as tx:
        return DashboardAssets(runtime.store).refresh(
            tx,
            context,
            asset_id,
            command.date_range.start if command.date_range else today,
            command.date_range.end if command.date_range else today,
        )


@router.get("/reports", response_model=ReportList)
def list_reports(
    context: Context,
    runtime: Runtime,
    view: Literal["all", "reports", "charts", "data"] = "all",
    q: Annotated[str, Query(max_length=240)] = "",
    category: DashboardCategory | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
):
    require(context, {"report_read"}, "tenant")
    with runtime.store.transaction() as tx:
        return reports.listing(
            tx, DashboardAssets(runtime.store), context, view, q, category, offset, limit
        )


@router.get("/reports/{identifier}", response_model=ReportDetail)
def read_report(
    identifier: UUID,
    context: Context,
    runtime: Runtime,
    kind: Literal["report", "dashboard", "chart", "data"] = "report",
    item_key: str | None = None,
):
    require(context, {"report_read"}, "tenant")
    with runtime.store.transaction() as tx:
        return reports.detail(
            tx, DashboardAssets(runtime.store), context, identifier, kind, item_key
        )
