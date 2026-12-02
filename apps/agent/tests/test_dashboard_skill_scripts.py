"""Exercise the shipped scripts on single-metric, mixed-dimension and mixed-shape data."""

import json
import runpy
from pathlib import Path

import pytest
from compass_agent.promptops import catalog
from compass_agent.promptops.errors import PromptError
from compass_agent.skills.package import build_skill_manifests

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "apps/agent/src/compass_agent/prompts/skills/executive_dashboard_and_report"
SCRIPTS = PACKAGE / "scripts"


def compile_bundle(sources, params=None, question="", learned=None):
    result = runpy.run_path(
        str(SCRIPTS / "build_dashboard_bundle.py"),
        run_name="__main__",
        init_globals={
            "data": {
                "datasets": sources,
                "params": params or {},
                "as_of_date": "2026-10-31",
                "request_text": question,
                "learned": learned or {},
            }
        },
    )["result"]
    return result


def validate(monkeypatch, bundle, *, learned=None, report=""):
    monkeypatch.syspath_prepend(str(ROOT / "deploy/sandbox/lib"))
    output = runpy.run_path(
        str(SCRIPTS / "validate_dashboard_and_report.py"),
        run_name="__main__",
        init_globals={
            "data": {
                "bundle": bundle,
                "params": {"report_markdown": report},
                "learned": learned or {},
            }
        },
    )
    return output["result"]["violations"]


def test_single_daily_metric_counts_large_integer_and_decimals_exactly(monkeypatch):
    sources = {
        "q": {
            "columns": ["stat_date", "orders", "spend"],
            "rows": [
                ["2026-10-01", 9007199254740993, "0.1"],
                ["2026-10-01", 2, "0.2"],
                ["2026-10-02", 0, "5"],
            ],
        }
    }
    result = compile_bundle(sources)
    bundle = result["bundle"]
    assert bundle["points"][0]["metrics"] == {"orders": 9007199254740995, "spend": 0.3}
    assert bundle["spec_json"]["cards"][0]["metric_keys"] == ["orders", "spend"]
    assert bundle["summary_json"]["dataset_1"] == {"orders": 9007199254740995, "spend": 5.3}
    assert [c["type"] for c in bundle["spec_json"]["cards"]] == ["kpi_card", "trend_line"]
    assert [(v["severity"], v["rule_code"]) for v in validate(monkeypatch, bundle)] == [
        ("warning", "dual_axis_advised")
    ]


def test_channels_weight_ratios_and_diagnose_report_without_blocking(monkeypatch):
    sources = {
        "sales": {
            "columns": ["date", "region", "channel", "profit", "sales"],
            "rows": [["2026-10-20", "北", "门店", 1, 2], ["2026-10-20", "南", "线上", 8, 10]],
        }
    }
    result = compile_bundle(
        sources,
        {
            "category": "channels",
            "datasets": {
                "daily": {"source_query_id": "sales", "ratios": {"margin": ["profit", "sales"]}}
            },
            "cards": [
                {
                    "type": "dual_axis_combo",
                    "dataset_id": "daily",
                    "metric_keys": ["sales", "margin"],
                }
            ],
        },
    )
    bundle = result["bundle"]
    assert bundle["summary_json"]["daily"]["margin"] == 0.75
    assert bundle["spec_json"]["filters"] == ["region", "channel"]
    assert [p["dims"] for p in bundle["points"]] == [
        {"region": "北", "channel": "门店"},
        {"region": "南", "channel": "线上"},
    ]
    warnings = validate(
        monkeypatch,
        bundle,
        report="毛利率 [[ref:card_1:margin|65%]]",
        learned={
            "dashboard_recipes.json": json.dumps(
                {
                    "channels": {
                        "required_metrics": ["roi"],
                        "required_card_types": ["dual_axis_combo"],
                    }
                }
            )
        },
    )
    assert {(w["severity"], w["rule_code"]) for w in warnings} == {
        ("warning", "workspace_recipe"),
        ("warning", "report_number"),
    }


def test_mixed_inventory_snapshot_and_sales_cube_detect_contradiction(monkeypatch):
    sources = {
        "a": {
            "columns": ["stat_date", "direct", "reseller", "total"],
            "rows": [["2026-10-30", "1", 2, 3], ["2026-10-31", 4, 5, 10]],
        },
        "b": {
            "columns": ["as_of", "sku", "warehouse", "stock"],
            "rows": [["2026-10-30", "A", "北", 5], ["2026-10-31", "B", "南", 3]],
        },
    }
    result = compile_bundle(
        sources,
        {
            "datasets": {
                "sales": {"source_query_id": "a"},
                "inventory": {"source_query_id": "b", "kind": "snapshot_table"},
            },
            "cards": [
                {
                    "type": "stacked_composition",
                    "dataset_id": "sales",
                    "total_key": "total",
                    "part_keys": ["direct", "reseller"],
                },
                {"type": "ranking_table", "dataset_id": "inventory"},
            ],
        },
    )
    bundle = result["bundle"]
    assert bundle["snapshots"][0]["rows"] == [
        {"as_of": "2026-10-31", "sku": "B", "warehouse": "南", "stock": 3}
    ]
    assert bundle["spec_json"]["date_range"] == {"start": "2026-10-30", "end": "2026-10-31"}
    violations = validate(monkeypatch, bundle)
    assert [(v["severity"], v["target_id"], v["rule_code"]) for v in violations] == [
        ("blocking", "card_1", "parts_total_mismatch")
    ]


def test_forged_handle_unlisted_script_and_empty_dataset_block():
    empty = compile_bundle({"q": {"columns": ["date", "v"], "rows": []}})
    assert empty["violations"][0]["severity"] == "blocking"
    missing = compile_bundle(
        {"q": {"columns": ["x"], "rows": [[1]]}},
        {"datasets": {"bad": {"source_query_id": "foreign_run"}}},
    )
    assert missing["violations"][0]["rule_code"] == "invalid_dataset"
    with pytest.raises(PromptError):
        catalog.normalize_path("skills/test_skill/../outside.py")
    files = dict(catalog.bundled())
    files["skills/executive_dashboard_and_report/scripts/unlisted.py"] = "pass"
    manifests, errors = build_skill_manifests(files)
    assert "builtin:executive_dashboard_and_report" not in manifests
    assert any("skill.yaml" in error for error in errors)


def test_default_window_daily_means_and_card_specific_narrative(monkeypatch):
    sources = {
        "q": {
            "columns": ["stat_date", "region", "sales", "profit"],
            "rows": [
                ["2026-09-30", "北", 1000, 100],
                ["2026-10-04", "南", 10, 1],
                ["2026-10-10", "北", 30, 5],
                ["2026-10-10", "南", 60, 40],
            ],
        }
    }
    params = {
        "default_window_days": 7,
        "datasets": {"daily": {"source_query_id": "q", "ratios": {"margin": ["profit", "sales"]}}},
        "cards": [
            {
                "card_id": "sum",
                "type": "kpi_card",
                "dataset_id": "daily",
                "metric_keys": ["sales", "margin"],
            },
            {
                "card_id": "avg",
                "type": "kpi_card",
                "dataset_id": "daily",
                "metric_keys": ["sales", "margin"],
                "reduce": "avg",
            },
        ],
    }
    bundle = compile_bundle(sources, params)["bundle"]
    assert bundle["spec_json"]["date_range"] == {"start": "2026-10-04", "end": "2026-10-10"}
    assert bundle["spec_json"]["available_date_range"]["start"] == "2026-09-30"
    assert len(bundle["points"]) == 4
    assert bundle["card_values"] == {
        "sum": {"sales": 100, "margin": 0.46},
        "avg": {"sales": 50, "margin": 0.3},
    }
    assert (
        validate(
            monkeypatch,
            bundle,
            report="日均 [[ref:avg:sales|50.00 元]]，毛利率 [[ref:avg:margin|30.00%]]",
        )
        == []
    )
    bundle["card_values"]["avg"]["sales"] = 100
    assert any(
        x["rule_code"] == "card_value_mismatch" and x["severity"] == "blocking"
        for x in validate(monkeypatch, bundle)
    )


def test_parts_check_preserves_integer_units_beyond_browser_precision(monkeypatch):
    huge = 2**53
    src = {
        "q": {
            "columns": ["stat_date", "a", "b", "total"],
            "rows": [["2026-10-01", huge, 2, huge + 1]],
        }
    }
    bundle = compile_bundle(
        src,
        {
            "cards": [
                {
                    "type": "stacked_composition",
                    "dataset_id": "dataset_1",
                    "part_keys": ["a", "b"],
                    "total_key": "total",
                }
            ]
        },
    )["bundle"]
    assert "parts_total_mismatch" in [v["rule_code"] for v in validate(monkeypatch, bundle)]


def test_default_binding_of_multiday_inventory_and_explicit_ninety_day_history(monkeypatch):
    from datetime import date, timedelta

    sources = {
        "q_stock": {
            "columns": ["stat_date", "sku", "warehouse", "stock"],
            "rows": [
                [d, sku, "北仓", balance]
                for d in ("2026-09-29", "2026-09-30", "2026-10-01")
                for sku, balance in (("A", 20), ("B", 14), ("C", 12), ("D", 8))
            ],
        },
        "q_sales": {
            "columns": ["stat_date", "sales"],
            "rows": [[(date(2026, 10, 1) - timedelta(days=n)).isoformat(), 100] for n in range(95)],
        },
    }
    output = compile_bundle(
        sources, question="用最新一天截面做 SKU 库存排名，另看90天销售趋势，每天更新。"
    )
    bundle = output["bundle"]
    assert bundle["spec_json"]["default_window_days"] == 90
    assert [b["kind"] for b in bundle["bindings_json"]["datasets"].values()] == [
        "snapshot_table",
        "timeseries_cube",
    ]
    assert bundle["summary_json"] == {"dataset_1": {"stock": 54}, "dataset_2": {"sales": 9000}}
    assert output["preview"]["snapshots"]["dataset_1"]["row_count"] == 4
    assert output["preview"]["snapshots"]["dataset_1"]["top_rows"][0]["sku"] == "A"
    assert validate(monkeypatch, bundle) == []
    failed = compile_bundle(
        {"q_stock": sources["q_stock"]},
        {"datasets": {"d": {"kind": "timeseries_cube", "source_query_id": "q_stock"}}},
    )
    assert "snapshot_table" in failed["violations"][0]["fix"]


def test_unknown_optional_filter_is_reported_and_available_metrics_still_build(monkeypatch):
    result = compile_bundle(
        {"q": {"columns": ["day", "region", "sales"], "rows": [["2026-10-01", "北", 4]]}},
        {"datasets": {"daily": {"source_query_id": "q", "dimensions": ["region", "warehouse"]}}},
    )
    bundle = result["bundle"]
    assert bundle["spec_json"]["filters"] == ["region"]
    assert bundle["summary_json"]["daily"] == {"sales": 4}
    assert [(v["severity"], v["rule_code"]) for v in validate(monkeypatch, bundle)] == [
        ("warning", "unavailable_dimensions")
    ]


@pytest.mark.parametrize("file_key", ["dashboard_recipes.json", "chart_and_narrative_rules.md"])
def test_signal_checks_temporary_qualifier_outside_model_quote(file_key, monkeypatch):
    from types import SimpleNamespace

    from compass_agent.skills.script_runtime import _revision_signal

    calls = []
    monkeypatch.setattr(
        "compass_agent.skills.evolution.enqueue_signal",
        lambda *args, **kwargs: calls.append(kwargs),
    )
    spec = SimpleNamespace(learned_files=[file_key], slug="test")
    revision = {"quote": "必须按渠道排序", "content": "{}", "file_key": file_key}
    run = SimpleNamespace(id="run")
    for question in ("仅本次必须按渠道排序。", "必须按渠道排序，仅本次。"):
        _revision_signal(
            SimpleNamespace(user_question=question), None, run, ("t", "w", "u"), spec, revision
        )
    assert calls == []
    _revision_signal(
        SimpleNamespace(user_question="仅本次筛选华东。以后必须按渠道排序。"),
        None,
        run,
        ("t", "w", "u"),
        spec,
        revision,
    )
    assert len(calls) == 1


def test_source_reader_honors_remaining_budget_before_opening_next_original():
    from types import SimpleNamespace

    from compass_agent.skills.script_runtime import read_dataset
    from compass_agent.tools.errors import ActionableToolRejected

    with pytest.raises(ActionableToolRejected, match="skill_script_input_limit"):
        read_dataset(None, SimpleNamespace(data={"rows": [["a" * 50]]}, original=None), 15)
    source = SimpleNamespace(data={}, original={"bytes": 40, "complete": True})
    with pytest.raises(ActionableToolRejected, match="skill_script_input_limit"):
        read_dataset(None, source, 20)


@pytest.mark.parametrize(
    "card",
    [
        {"type": "kpi_card", "title": "最近7天日均GMV", "reduce": "sum", "metric_keys": ["sales"]},
        {
            "type": "kpi_card",
            "title": "经营数据",
            "reduce": "sum",
            "metrics": [{"key": "sales", "label": "销售额", "reduce": "avg"}],
        },
    ],
)
def test_reconcile_explicit_daily_average_title_and_metric_override(card, monkeypatch):
    result = compile_bundle(
        {
            "q": {
                "columns": ["stat_date", "sales"],
                "rows": [["2026-10-01", 50], ["2026-10-02", 150]],
            }
        },
        {"cards": [{**card, "dataset_id": "dataset_1"}]},
    )
    bundle = result["bundle"]
    assert bundle["spec_json"]["cards"][0]["reduce"] == "avg"
    assert bundle["card_values"]["card_1"]["sales"] == 100
    vs = validate(monkeypatch, bundle, report="日均 [[ref:card_1:sales|100元]]")
    assert [v["rule_code"] for v in vs] == (
        ["daily_average_normalized"] if "metric_keys" in card else []
    )


def test_user_ratio_formula_combo_and_daily_average_survive_minimal_layout(monkeypatch):
    source = {
        "q": {
            "columns": ["stat_date", "region", "channel", "gmv", "gross_profit", "orders"],
            "rows": [
                ["2026-11-28", "华东", "直营", 100, 20, 3],
                ["2026-11-28", "华南", "分销", 100, 30, 4],
                ["2026-11-30", "华东", "直营", 800, 100, 20],
            ],
        }
    }
    question = (
        "展示渠道销售额和毛利率双轴趋势。"
        "毛利率口径是 gross_profit 合计除以 gmv 合计。再展示日均销售额。"
    )
    out = compile_bundle(
        source, {"category": "channels", "datasets": {"daily": {"source_query_id": "q"}}}, question
    )
    bundle = out["bundle"]
    assert bundle["bindings_json"]["datasets"]["daily"]["ratios"] == {
        "gross_margin": ["gross_profit", "gmv"]
    }
    assert bundle["summary_json"]["daily"]["gross_margin"] == 0.15
    cards = bundle["spec_json"]["cards"]
    combo = next(c for c in cards if c["type"] == "dual_axis_combo")
    assert combo["metric_keys"] == ["gmv", "gross_margin"]
    assert combo["metrics"][1]["unit"] == "%"
    avg = next(c for c in cards if c.get("reduce") == "avg")
    assert bundle["card_values"][avg["card_id"]] == {"gmv": 500}
    assert bundle["card_values"][combo["card_id"]] == {"gmv": 1000, "gross_margin": 0.15}
    assert not [
        x
        for x in validate(
            monkeypatch, bundle, report=f"毛利率 [[ref:{combo['card_id']}:gross_margin|15.00%]]"
        )
        if x["rule_code"] == "report_number"
    ]


def test_explicit_formula_uses_authorized_measure_names_and_respects_negation():
    source = {"q": {"columns": ["stat_date", "units", "views"], "rows": [["2026-10-01", 4, 20]]}}
    bundle = compile_bundle(
        source, question="请展示 conversion = units / views 的趋势，不要双轴。"
    )["bundle"]
    assert bundle["summary_json"]["dataset_1"]["conversion"] == 0.2
    assert "dual_axis_combo" not in {c["type"] for c in bundle["spec_json"]["cards"]}
    source = {
        "q": {"columns": ["stat_date", "gmv", "gross_profit"], "rows": [["2026-09-01", 8, 4]]}
    }
    unbound = compile_bundle(
        source, question="毛利率口径是 gross_profit 合计除以 missing_sales 合计。"
    )["bundle"]
    assert unbound["bindings_json"]["datasets"]["dataset_1"]["ratios"] == {}


@pytest.mark.parametrize(
    "source_date,expected,basis",
    [("2026-09-25", "2026-09-25", "source_as_of"), (None, "2026-10-31", "query_date")],
)
def test_snapshot_query_need_not_project_filtered_date_column(source_date, expected, basis):
    source = {
        "q": {
            "columns": ["region", "sku", "stock"],
            "rows": [["东", "A", 11], ["西", "B", 7]],
            "as_of_date": source_date,
        }
    }
    opts = {
        "datasets": {
            "stock": {"source_query_id": "q", "kind": "snapshot_table", "date_column": "stat_date"}
        }
    }
    bundle = compile_bundle(source, opts)["bundle"]
    assert bundle["snapshots"][0]["as_of_date"] == expected
    assert len(bundle["snapshots"][0]["rows"]) == 2
    assert bundle["bindings_json"]["datasets"]["stock"]["date_basis"] == basis
    assert bundle["bindings_json"]["datasets"]["stock"]["date_column"] == "stat_date"


def test_known_source_window_date_reaches_snapshot_without_date_projection():
    from compass_agent.skills.artifacts import query_metadata

    source = {"columns": ["sku", "stock"], "rows": [["a", 7]]}
    private_plan = {
        "kind": "sql_query",
        "sql": "SELECT sku,stock FROM retail.inventory WHERE stat_date = DATE '2026-09-20'",
    }
    source = {**source, **query_metadata("dashboard_bundle", private_plan)}
    out = compile_bundle(
        {"q": source},
        {
            "datasets": {
                "inventory": {
                    "source_query_id": "q",
                    "kind": "snapshot_table",
                    "date_column": "stat_date",
                }
            }
        },
    )
    assert out["bundle"]["snapshots"][0]["as_of_date"] == "2026-09-20"
    assert query_metadata("other_artifact", private_plan) == {}


@pytest.mark.parametrize(
    ("name", "formula"),
    [
        ("gross_margin", "毛利率口径是 gross_profit 除以 missing_sales"),
        ("conversion", "conversion = gross_profit / gmv_private"),
        ("conversion", "conversion = gross_profit / gmv * 7"),
        ("conversion", "conversion = gross_profit / gmv / orders"),
    ],
)
def test_invalid_explicit_formula_removes_matching_workspace_fallback(monkeypatch, name, formula):
    src = {
        "q": {
            "columns": ["stat_date", "gmv", "gross_profit", "orders"],
            "rows": [["2026-10-01", 100, 20, 4]],
        }
    }
    learned = {
        "dashboard_recipes.json": json.dumps(
            {"overview": {"ratios": {name: ["gross_profit", "gmv"]}}}
        )
    }
    bundle = compile_bundle(src, question=formula, learned=learned)["bundle"]
    assert name not in bundle["summary_json"]["dataset_1"]
    assert bundle["bindings_json"]["datasets"]["dataset_1"]["ratios"] == {}
    assert bundle["summary_json"]["dataset_1"]["gmv"] == 100
    assert any(v["rule_code"] == "unavailable_formula" for v in validate(monkeypatch, bundle))


def test_same_named_alias_replaced_and_invalid_learned_dimension_ignored():
    src = {
        "q": {
            "columns": ["stat_date", "gmv", "gross_profit", "orders", "region"],
            "rows": [["2026-10-01", 100, 20, 4, "北"]],
        }
    }
    learned = {
        "dashboard_recipes.json": json.dumps(
            {"overview": {"ratios": {"毛利率": ["gross_profit", "gmv"], "bad": ["gmv", "region"]}}}
        )
    }
    plan = {"cards": [{"type": "kpi_card", "dataset_id": "dataset_1", "metric_keys": ["毛利率"]}]}
    bundle = compile_bundle(
        src, plan, question="毛利率口径是 gross_profit 除以 orders。", learned=learned
    )["bundle"]
    assert bundle["bindings_json"]["datasets"]["dataset_1"]["ratios"] == {
        "gross_margin": ["gross_profit", "orders"]
    }
    assert bundle["card_values"]["card_1"] == {"gross_margin": 5}
    assert not {"毛利率", "bad"} & set(bundle["summary_json"]["dataset_1"])


def test_mean_shares_longest_ratio_label_and_combo_can_compare_additive_measures():
    src = {
        "q": {
            "columns": ["stat_date", "gmv", "gross_profit", "orders"],
            "rows": [["2026-10-01", 100, 10, 2], ["2026-10-02", 300, 90, 5]],
        }
    }
    bundle = compile_bundle(src, question="请展示日均毛利率。销售额与订单数用双轴展示。")["bundle"]
    avg = next(c for c in bundle["spec_json"]["cards"] if c.get("reduce") == "avg")
    assert bundle["card_values"][avg["card_id"]] == {"gross_margin": 0.2}
    combos = [c for c in bundle["spec_json"]["cards"] if c["type"] == "dual_axis_combo"]
    assert [c["metric_keys"] for c in combos] == [["gmv", "orders"]]


@pytest.mark.parametrize(
    ("wording", "expected"),
    [
        ("请展示毛利率，口径以 gross_profit / orders 为准。", 5),
        ("展示毛利率，按 SUM(gross_profit) / SUM(orders) 计算。", 5),
        ("请展示毛利率，口径以 gross_profit / orders_private 为准。", None),
    ],
)
def test_adjacent_qualification_overrides_single_named_ratio(wording, expected):
    src = {
        "q": {
            "columns": ["stat_date", "gmv", "gross_profit", "orders"],
            "rows": [["2026-10-01", 100, 20, 4]],
        }
    }
    learned = {
        "dashboard_recipes.json": json.dumps(
            {"overview": {"ratios": {"毛利率": ["gross_profit", "gmv"]}}}
        )
    }
    bundle = compile_bundle(src, question=wording, learned=learned)["bundle"]
    totals = bundle["summary_json"]["dataset_1"]
    assert totals.get("gross_margin") == expected
    assert "毛利率" not in totals
    assert bool(bundle["normalization_warnings"]) == (expected is None)
