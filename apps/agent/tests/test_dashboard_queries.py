"""Units for time buckets and additive ratio reconstruction across multiple dimensions."""

from datetime import date
from decimal import Decimal

import pytest
from compass_agent.dashboards.query_service import aggregate, number
from compass_agent.schemas import DashboardRange
from pydantic import ValidationError


def test_week_grain_is_iso_monday_and_ratio_uses_selected_amounts():
    binding = {"metrics": ["orders", "visits"], "ratios": {"conversion": ["orders", "visits"]}}
    rows, total, averages = aggregate(
        [
            (date(2026, 11, 22), {"region": "A"}, {"orders": 1, "visits": 2}),
            (date(2026, 11, 23), {"region": "A"}, {"orders": 4, "visits": 8}),
            (date(2026, 11, 24), {"region": "B"}, {"orders": 3, "visits": 20}),
        ],
        binding,
        "week",
        "region",
    )
    assert [r["stat_date"] for r in rows] == ["2026-11-16", "2026-11-23", "2026-11-23"]
    assert [r["region"] for r in rows] == ["A", "A", "B"]
    assert averages == {"orders": 8 / 3, "visits": 10, "conversion": 23 / 60}
    assert total == {"orders": 8, "visits": 30, "conversion": 8 / 30}


def test_month_boundary_and_zero_denominator():
    rows, _, averages = aggregate(
        [(date(2026, 1, 31), {}, {"n": 1, "d": 0}), (date(2026, 2, 1), {}, {"n": 2, "d": 4})],
        {"metrics": ["n", "d"], "ratios": {"rate": ["n", "d"]}},
        "month",
        None,
    )
    assert averages["rate"] == 0.5
    assert [(r["stat_date"], r["rate"]) for r in rows] == [
        ("2026-01-01", None),
        ("2026-02-01", 0.5),
    ]


def test_decimal_validation_and_reversed_dates():
    assert number("0.10") + number("0.20") == Decimal("0.30")
    with pytest.raises(ValueError):
        number(float("nan"))
    with pytest.raises(ValidationError):
        DashboardRange(start=date(2026, 2, 1), end=date(2026, 1, 31))


def test_browser_payload_preserves_counts_outside_javascript_number_range():
    from compass_agent.schemas import DashboardQueryResult

    big = 9007199254740995
    value = DashboardQueryResult.model_validate(
        {
            "datasets": {
                "sales": {
                    "kind": "timeseries_cube",
                    "rows": [{"amount": big, "delta": -big}],
                    "totals": {"orders": 42, "amount": big},
                    "restricted": False,
                    "truncated": False,
                }
            },
            "filter_options": {},
        }
    ).model_dump(mode="json")
    dataset = value["datasets"]["sales"]
    assert dataset["rows"] == [{"amount": str(big), "delta": str(-big)}]
    assert dataset["totals"] == {"orders": 42, "amount": str(big)}


@pytest.mark.parametrize(
    ("kind", "predicate", "required"),
    [
        (
            "snapshot_table",
            "stat_date BETWEEN '2026-11-24' AND '2026-11-30'",
            ["'2026-11-25'", "'2026-12-01'"],
        ),
        (
            "snapshot_table",
            "stat_date >= '2026-11-24' AND stat_date < '2026-12-01'",
            ["'2026-11-25'", "'2026-12-02'"],
        ),
        (
            "snapshot_table",
            "stat_date >= DATE '2026-11-30' - INTERVAL '29 days'",
            ["'2026-12-01'", "'29 days'", "stat_date <= '2026-12-01'"],
        ),
        (
            "timeseries_cube",
            "stat_date >= DATE '2026-11-30' - INTERVAL '29 days'",
            ["'2026-12-29'", "'29 days'", "stat_date <= '2026-12-01'"],
        ),
        (
            "timeseries_cube",
            "DATE '2026-11-30' = s.stat_date",
            ["BETWEEN '2026-11-30' AND '2026-12-01'"],
        ),
        (
            "snapshot_table",
            "s.stat_date=(SELECT max(stat_date) FROM public.sales WHERE region='East')",
            ["region = 'East' AND stat_date <= '2026-12-01'"],
        ),
        (
            "snapshot_table",
            "stat_date >= current_date - interval '7 days' AND stat_date < current_date",
            ["'2026-12-02'", "'7 days'"],
        ),
    ],
)
def test_source_windows_follow_delivery_date_preserving_business_filters(kind, predicate, required):
    from compass_agent.dashboards.replay import refresh_sql

    query, relations = refresh_sql(
        "SELECT amount FROM public.sales s WHERE channel='store' AND " + predicate,
        {"kind": kind},
        date(2026, 11, 30),
        date(2026, 12, 1),
    )
    assert "channel = 'store'" in query and relations == ["public.sales"]
    assert all(fragment in query for fragment in required)


def test_ambiguous_date_form_returns_a_repairable_failure():
    from compass_agent.dashboards.replay import UnboundRefreshWindow, refresh_sql

    with pytest.raises(UnboundRefreshWindow, match="日期"):
        refresh_sql(
            "SELECT x FROM public.sales WHERE stat_date=DATE '2026-11-24' + interval '1 month'",
            {"kind": "snapshot_table"},
            date(2026, 12, 1),
            date(2026, 12, 1),
        )


def test_metric_refresh_preserves_snapshot_window_and_recomputes_independent_cube_days():
    from compass_agent.dashboards.sources import metric_windows

    params = {"start": "2026-11-24", "end": "2026-12-01"}
    day, following = date(2026, 12, 1), date(2026, 12, 2)
    assert list(metric_windows(params, "snapshot_table", day, following)) == [
        (following, date(2026, 11, 26), date(2026, 12, 3))
    ]
    assert list(metric_windows(params, "timeseries_cube", day, following)) == [
        (day, day, following),
        (following, following, date(2026, 12, 3)),
    ]


@pytest.mark.parametrize("days,start", [(730, date(2024, 12, 3)), (10**12, date.min)])
def test_display_window_is_independent_of_retention(days, start):
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from uuid import uuid4

    from compass_agent.dashboards.query_service import visible_period
    from compass_agent.schemas import DashboardSpec

    spec = DashboardSpec.model_validate(
        {
            "default_window_days": days,
            "cards": [{"type": "trend_line", "card_id": "c", "dataset_id": "daily"}],
        }
    )
    tx = MagicMock()
    end = date(2026, 12, 2)
    tx.execute.return_value.one.side_effect = [(end, end), (None, None)]
    asset = SimpleNamespace(id=uuid4(), spec_json=spec.model_dump())
    assert visible_period(tx, asset, {"daily"}) == DashboardRange(start=start, end=end)


@pytest.mark.parametrize(
    ("where", "day"),
    [
        ("stat_date='2026-12-01' ORDER BY region, stock DESC", date(2026, 12, 1)),
        ("region='East' AND stat_date < DATE '2026-12-02'", date(2026, 12, 1)),
        ("stat_date BETWEEN '2026-11-25' AND '2026-12-01'", date(2026, 12, 1)),
        ("stat_date >= DATE '2026-11-25'", None),
        ("stat_date='2026-12-01' OR region='East'", None),
        ("birth_date < DATE '2026-12-02'", None),
    ],
)
def test_snapshot_source_cutoff_requires_a_bound_business_date(where, day):
    from compass_agent.dashboards.replay import snapshot_as_of

    assert (
        snapshot_as_of(
            {"kind": "sql_query", "sql": "SELECT region,stock FROM retail.inventory WHERE " + where}
        )
        == day
    )


def test_snapshot_uses_last_included_metric_day():
    from compass_agent.dashboards.replay import snapshot_as_of

    assert snapshot_as_of(
        {"kind": "metric_query", "parameters": {"start": "2026-11-25", "end": "2026-12-02"}}
    ) == date(2026, 12, 1)
