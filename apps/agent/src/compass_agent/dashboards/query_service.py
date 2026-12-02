"""Filter materialized observations and compute ratios after summing their atomic measures."""

import hashlib
import json
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

from sqlalchemy import Numeric, cast, delete, func, literal, select
from sqlalchemy.dialects.postgresql import JSONB, insert

from compass_agent.dashboards.entities import DashboardPoint, DashboardSnapshot
from compass_agent.models.errors import ModelError

DISPLAY_LIMIT = 2000


def number(value):
    try:
        result = Decimal(str(value))
        if not result.is_finite():
            raise ValueError()
        return result
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("invalid numeric measure") from exc


def decimal_ratios(measures, binding):
    row = dict(measures)
    for name, (numerator, denominator) in binding.get("ratios", {}).items():
        divisor = measures.get(denominator)
        row[name] = measures.get(numerator, Decimal(0)) / divisor if divisor else None
    return row


def json_number(v):
    if v is None:
        return None
    if v == v.to_integral():
        return int(v)
    return format(v, "f") if abs(v) > 2**53 - 1 else float(v)


def with_ratios(measures, binding):
    return {k: json_number(v) for k, v in decimal_ratios(measures, binding).items()}


def date_key(value: date, grain):
    if grain == "week":
        return value - timedelta(days=value.weekday())
    if grain == "month":
        return value.replace(day=1)
    return None if grain == "total" else value


def aggregate(points, binding, grain, group_by):
    buckets = defaultdict(lambda: defaultdict(Decimal))
    totals = defaultdict(Decimal)
    daily = defaultdict(lambda: defaultdict(Decimal))
    for day, dims, metrics in points:
        key = (date_key(day, grain), str(dims.get(group_by, "")) if group_by else "")
        for metric in binding["metrics"]:
            raw = metrics.get(metric)
            if raw is None:
                continue
            value = number(raw)
            daily[day][metric] += value
            totals[metric] += value
            buckets[key][metric] += value
    rows = [
        {
            **({"stat_date": day.isoformat()} if day else {}),
            **({group_by: group} if group_by else {}),
            **with_ratios(metrics, binding),
        }
        for (day, group), metrics in sorted(buckets.items())
    ]
    daily_sums = defaultdict(Decimal)
    day_counts = defaultdict(int)
    for measures in daily.values():
        for metric, value in decimal_ratios(measures, binding).items():
            if value is not None:
                daily_sums[metric] += value
                day_counts[metric] += 1
    means = {
        metric: json_number(amount / day_counts[metric]) for metric, amount in daily_sums.items()
    }
    return rows, with_ratios(totals, binding), means


def store_points(tx, asset_id, dataset_id, points, now):
    # A dataset may have several rows for the same date and dimension combination.
    buckets = defaultdict(lambda: defaultdict(Decimal))
    for point in points:
        dims = json.dumps(
            {k: str(v) for k, v in point["dims"].items()}, sort_keys=True, ensure_ascii=False
        )
        day = date.fromisoformat(str(point["stat_date"]))
        for key, value in point["metrics"].items():
            if value is not None:
                buckets[day, dims][key] += number(value)
    records = [
        dict(
            dashboard_id=asset_id,
            dataset_id=dataset_id,
            stat_date=day,
            dims_json=json.loads(dims),
            dims_hash=hashlib.md5(dims.encode(), usedforsecurity=False).hexdigest(),
            metrics_json=with_ratios(values, {}),
            updated_at=now,
        )
        for (day, dims), values in buckets.items()
    ]
    statement = insert(DashboardPoint)
    if records:
        tx.execute(
            statement.on_conflict_do_update(
                constraint="uq_dashboard_point_key",
                set_={"metrics_json": statement.excluded.metrics_json, "updated_at": now},
            ),
            records,
        )


def store_snapshot(tx, asset_id, dataset_id, day, schema, rows, now):
    from uuid import uuid4

    statement = insert(DashboardSnapshot).values(
        id=uuid4(),
        dashboard_id=asset_id,
        dataset_id=dataset_id,
        as_of_date=day,
        schema_json=schema,
        rows_json=rows,
        row_count=len(rows),
        updated_at=now,
    )
    tx.execute(
        statement.on_conflict_do_update(
            constraint="uq_dashboard_snapshot_key",
            set_={
                "rows_json": statement.excluded.rows_json,
                "schema_json": statement.excluded.schema_json,
                "row_count": len(rows),
                "updated_at": now,
            },
        )
    )
    latest = (
        select(func.max(DashboardSnapshot.as_of_date))
        .where(
            DashboardSnapshot.dashboard_id == asset_id, DashboardSnapshot.dataset_id == dataset_id
        )
        .scalar_subquery()
    )
    tx.execute(
        delete(DashboardSnapshot).where(
            DashboardSnapshot.dashboard_id == asset_id,
            DashboardSnapshot.dataset_id == dataset_id,
            DashboardSnapshot.as_of_date < latest,
        )
    )


def visible_period(tx, asset, visible):
    from compass_agent.schemas import DashboardRange

    dates = []
    for table, column in (
        (DashboardPoint, DashboardPoint.stat_date),
        (DashboardSnapshot, DashboardSnapshot.as_of_date),
    ):
        bounds = tx.execute(
            select(func.min(column), func.max(column)).where(
                table.dashboard_id == asset.id, table.dataset_id.in_(visible)
            )
        ).one()
        dates.extend(v for v in bounds if v is not None)
    if not dates:
        return None
    end = max(dates)
    days = asset.spec_json.get("default_window_days")
    start = (
        end - timedelta(days=min(days - 1, end.toordinal() - 1))
        if isinstance(days, int) and days > 0
        else min(dates)
    )
    return DashboardRange(start=start, end=end)


def query_data(tx, asset, command, visible):
    datasets = asset.bindings_json["datasets"]
    period = command.date_range
    if period is None and asset.spec_json.get("default_window_days"):
        period = visible_period(tx, asset, visible)
    dimensions = {d for b in datasets.values() for d in b["dimensions"]}
    if set(command.filters) - dimensions or (
        command.group_by and command.group_by not in dimensions
    ):
        raise ModelError("invalid_parameters", 422)
    values = defaultdict(set)
    result = {}
    for key, binding in datasets.items():
        output = {
            "kind": binding["kind"],
            "rows": [],
            "totals": {},
            "daily_averages": {},
            "restricted": key not in visible,
            "truncated": False,
        }
        result[key] = output
        if key not in visible:
            continue
        applicable = set(command.filters) <= set(binding["dimensions"])
        if binding["kind"] == "timeseries_cube":
            base = [
                DashboardPoint.dashboard_id == asset.id,
                DashboardPoint.dataset_id == key,
            ]
            if period:
                base.append(DashboardPoint.stat_date.between(period.start, period.end))
            pairs = func.jsonb_each_text(DashboardPoint.dims_json).table_valued(
                "key", "value", joins_implicitly=True
            )
            choices = (
                select(pairs.c.key, pairs.c.value)
                .distinct()
                .select_from(DashboardPoint)
                .where(*base, pairs.c.key.in_(binding["dimensions"]))
            )
            for name, value in tx.execute(choices):
                values[name].add(value)
            if not applicable:
                continue
            if command.filters:
                base.append(DashboardPoint.dims_json.cast(JSONB).contains(command.filters))
            # Aggregate dimensions in PostgreSQL before transferring the daily series.
            # An arbitrary filter can select thousands of source buckets for one day.
            measures = binding["metrics"]
            dim = (
                DashboardPoint.dims_json[command.group_by].as_string()
                if command.group_by
                else literal("")
            )
            sums = [
                func.sum(cast(DashboardPoint.metrics_json[m].as_string(), Numeric))
                for m in measures
            ]
            query = (
                select(DashboardPoint.stat_date, dim, *sums)
                .where(*base)
                .group_by(DashboardPoint.stat_date)
            )
            if command.group_by:
                query = query.group_by(dim)
            points = (
                (
                    day,
                    {command.group_by: value} if command.group_by else {},
                    dict(zip(measures, numbers, strict=True)),
                )
                for day, value, *numbers in tx.execute(query)
            )
            rows, totals, means = aggregate(points, binding, command.grain, command.group_by)
        else:
            query = select(DashboardSnapshot).where(
                DashboardSnapshot.dashboard_id == asset.id, DashboardSnapshot.dataset_id == key
            )
            if period:
                query = query.where(DashboardSnapshot.as_of_date.between(period.start, period.end))
            snapshot = tx.scalar(query.order_by(DashboardSnapshot.as_of_date.desc()).limit(1))
            rows = []
            for row in snapshot.rows_json if snapshot else ():
                for dim in binding["dimensions"]:
                    if row.get(dim) is not None:
                        values[dim].add(str(row[dim]))
                if applicable and all(str(row.get(k)) == v for k, v in command.filters.items()):
                    rows.append(row)
            # A balance can be added across entities within one selected snapshot.
            # Non-additive measures (e.g. unique visitors) keep their row-level meaning.
            totals = {}
            for metric in binding.get("snapshot_total_metrics", ()):
                present = [number(row[metric]) for row in rows if row.get(metric) is not None]
                if present:
                    totals[metric] = json_number(sum(present, Decimal()))
            means = {}
        output.update(
            rows=rows[:DISPLAY_LIMIT],
            totals=totals,
            daily_averages=means,
            truncated=len(rows) > DISPLAY_LIMIT,
        )
    return {"datasets": result, "filter_options": {k: sorted(v) for k, v in values.items()}}
