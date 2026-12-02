"""Read-only report space projections; charts and datasets keep their parent asset ACL."""

from sqlalchemy import select
from sqlalchemy.orm import defer

from compass_agent.dashboards.entities import DashboardAsset, ReportAsset
from compass_agent.dashboards.query_service import query_data
from compass_agent.dashboards.sources import current_sources
from compass_agent.models.errors import ModelError
from compass_agent.schemas import DashboardQuery


def _item(asset, kind, title, *, report=None, key=None):
    return {
        "id": report.id if report else asset.id,
        "dashboard_id": asset.id,
        "item_key": key,
        "source_session_id": asset.source_session_id,
        "kind": kind,
        "category": asset.category,
        "title": title,
        "excerpt": report.excerpt if report else "",
        "published_at": asset.published_at,
    }


def _entries(tx, service, context, asset, view):
    visible = current_sources(service.store, tx, context, asset)
    datasets = asset.bindings_json["datasets"]
    complete = set(datasets) == visible
    if view in ("all", "dashboard") and complete:
        yield _item(asset, "dashboard", asset.title)
    if view in ("all", "reports", "report") and complete:
        report = tx.scalar(
            select(ReportAsset)
            .where(ReportAsset.dashboard_id == asset.id, ReportAsset.status == "published")
            .options(defer(ReportAsset.markdown_body))
        )
        if report:
            yield _item(asset, "report", report.title, report=report)
    if view in ("charts", "chart"):
        for card in asset.spec_json["cards"]:
            if card["dataset_id"] in visible:
                yield _item(
                    asset, "chart", card.get("title") or card["card_id"], key=card["card_id"]
                )
    if view in ("data",):
        for key, dataset in datasets.items():
            if key in visible:
                yield _item(asset, "data", dataset.get("title") or key, key=key)


def listing(tx, service, context, view, q, category, offset, limit):
    query = select(DashboardAsset).where(
        *service.scope(context), DashboardAsset.status == "published"
    )
    if category:
        query = query.where(DashboardAsset.category == category)
    items = []
    for asset in tx.scalars(
        query.order_by(DashboardAsset.published_at.desc(), DashboardAsset.id.desc())
    ):
        for item in _entries(tx, service, context, asset, view):
            if q and q.casefold() not in (item["title"] + " " + item["excerpt"]).casefold():
                continue
            if offset:
                offset -= 1
            else:
                items.append(item)
                if len(items) == limit:
                    return {"items": items}
    return {"items": items}


def detail(tx, service, context, identifier, kind, key):
    if kind == "report":
        report = tx.scalar(
            select(ReportAsset).where(
                ReportAsset.id == identifier,
                ReportAsset.status == "published",
                ReportAsset.tenant_id == context.scope.tenant_id,
                ReportAsset.workspace_id == context.scope.workspace_id,
            )
        )
        if not report:
            raise ModelError("not_found", 404)
        asset_id = report.dashboard_id
    else:
        asset_id = identifier
        report = None
    asset = service.asset(tx, context, asset_id)
    if asset.status != "published":
        raise ModelError("not_found", 404)
    item = next(
        (it for it in _entries(tx, service, context, asset, kind) if it["item_key"] == key), None
    )
    if not item:
        raise ModelError("not_found", 404)
    if report:
        return {**item, "markdown_body": report.markdown_body}
    card = None
    if kind == "chart":
        card = next(c for c in asset.spec_json["cards"] if c["card_id"] == key)
        key = card["dataset_id"]
    command = DashboardQuery()
    if card and card.get("type") == "ranking_table":
        binding = asset.bindings_json["datasets"][key]
        dimension = card.get("group_by")
        if binding["kind"] == "timeseries_cube" and dimension in binding["dimensions"]:
            command = DashboardQuery(grain="total", group_by=dimension)
    datasets = query_data(tx, asset, command, current_sources(service.store, tx, context, asset))[
        "datasets"
    ]
    result = datasets.get(key, {})
    return {
        **item,
        "card": card,
        "rows": result.get("rows", []),
        "totals": result.get("totals", {}),
        "daily_averages": result.get("daily_averages", {}),
        "truncated": result.get("truncated", False),
    }
