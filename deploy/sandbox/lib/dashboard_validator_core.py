"""Deterministic numerical and rendering checks for declarative dashboards."""

import json
import math
import re
from collections import defaultdict
from decimal import Decimal


def validate(bundle, learned, inverse_metrics):
    spec = bundle.get("spec_json", {})
    cards = spec.get("cards", [])
    datasets = bundle.get("bindings_json", {}).get("datasets", {})
    points, snapshots = bundle.get("points", []), bundle.get("snapshots", [])
    report = bundle.get("report_markdown", "")
    violations = list(bundle.get("normalization_warnings", []))

    def issue(severity, target, rule, fix):
        violations.append(
            {"severity": severity, "target_id": target, "rule_code": rule, "fix": fix}
        )

    if not cards or not (points or any(s.get("rows") for s in snapshots)):
        issue("blocking", "dashboard", "empty_dashboard", "请选择有数据的查询与卡片。")
        return violations
    for dataset, binding in datasets.items():
        if missing := binding.get("omitted_dimensions"):
            issue(
                "warning",
                dataset,
                "unavailable_dimensions",
                "查询未提供以下筛选维度：" + "、".join(missing),
            )
    observed_metrics, observed_types = set(), set()
    totals_by_card = {}
    for card in cards:
        cid, dataset, kind = card["card_id"], card["dataset_id"], card["type"]
        if dataset not in datasets:
            issue("blocking", cid, "unknown_dataset", "卡片应引用本看板已绑定的数据集。")
            continue
        metrics = card.get("metric_keys", [])
        observed_metrics.update(metrics)
        observed_types.add(kind)
        rows = [p["metrics"] for p in points if p["dataset_id"] == dataset]
        summary = bundle.get("summary_json", {}).get(dataset, {})
        actual = bundle.get("card_values", {}).get(cid, summary)
        totals_by_card[cid] = {k: actual.get(k) for k in metrics}
        if kind == "kpi_card" and "card_values" in bundle and rows:
            window = spec["date_range"]
            selected_days = defaultdict(lambda: defaultdict(Decimal))
            for point in points:
                if (
                    point["dataset_id"] == dataset
                    and window["start"] <= point["stat_date"] <= window["end"]
                ):
                    day = selected_days[point["stat_date"]]
                    for key, value in point["metrics"].items():
                        day[key] += Decimal(str(value))
            ratios = datasets[dataset].get("ratios", {})
            reductions = {
                m["key"]: m.get("reduce", card.get("reduce")) for m in card.get("metrics", [])
            }
            for key in metrics:
                reduce = reductions.get(key, card.get("reduce"))
                expected = None
                if key in ratios:
                    n, d = ratios[key]
                    if reduce == "avg":
                        values = [day[n] / day[d] for day in selected_days.values() if day[d]]
                        expected = sum(values) / len(values) if values else None
                    else:
                        den = sum(day[d] for day in selected_days.values())
                        expected = (
                            sum(day[n] for day in selected_days.values()) / den if den else None
                        )
                elif selected_days:
                    total = sum(day[key] for day in selected_days.values())
                    expected = total / len(selected_days) if reduce == "avg" else total
                observed = actual.get(key)
                if expected is None and observed is None:
                    continue
                if (
                    expected is None
                    or observed is None
                    or abs(Decimal(str(observed)) - expected)
                    > Decimal("0.000001") * (1 if key not in ratios else max(1, abs(expected)))
                ):
                    issue(
                        "blocking",
                        cid,
                        "card_value_mismatch",
                        "请按所选窗口与卡片汇总方式重新计算。",
                    )
        parts, total = card.get("part_keys", []), card.get("total_key")
        if (
            total
            and parts
            and any(
                total not in row
                or any(k not in row for k in parts)
                or abs(Decimal(str(row[total])) - sum(Decimal(str(row[k])) for k in parts))
                > Decimal("0.000001")
                for row in rows
            )
        ):
            issue("blocking", cid, "parts_total_mismatch", "请核对总计与分项的取数口径。")
        for key, (num, den) in datasets[dataset].get("ratios", {}).items():
            if (
                key in summary
                and summary.get(den)
                and not math.isclose(
                    summary[key], summary[num] / summary[den], rel_tol=1e-6, abs_tol=1e-8
                )
            ):
                issue("blocking", cid, "ratio_mismatch", "请从汇总分子和分母重算比率。")
        magnitudes = [abs(summary[k]) for k in metrics if summary.get(k)]
        if (
            kind in {"trend_line", "stacked_composition"}
            and magnitudes
            and max(magnitudes) / min(magnitudes) >= 100
        ):
            issue("warning", cid, "dual_axis_advised", "量纲跨度较大，建议使用双轴或分图。")
        for metric in card.get("metrics", []):
            if metric["key"] in inverse_metrics and metric.get("polarity") != "down_good":
                issue("warning", cid, "inverse_polarity", "逆向指标建议标为 down_good。")
        if kind == "stacked_composition" and card.get("percent_stack") and metrics:
            if any(abs(sum(row.get(k, 0) for k in metrics) - 1) > 0.001 for row in rows):
                issue("warning", cid, "composition_sum", "请核对构成比例是否合计为 100%。")
    for match in re.finditer(
        r"\[\[ref:([^:\]|]+):([^\]|]+)\|(-?[\d,.]+)\s*(%)?\s*(?:元|件|单|人|个|次)?\]\]", report
    ):
        cid, key, value, percent = match.groups()
        expected = totals_by_card.get(cid, {}).get(key)
        try:
            observed = Decimal(value.replace(",", "")) / (100 if percent else 1)
        except ArithmeticError:
            observed = None
        if (
            expected is None
            or observed is None
            or abs(Decimal(str(expected)) - observed) > Decimal("0.005") / (100 if percent else 1)
        ):
            issue("warning", cid, "report_number", f"请核对报告中 {key} 的展示值。")
    try:
        prefs = json.loads(learned.get("dashboard_recipes.json", "{}"))
        recipe = prefs.get(bundle.get("category"), {})
        missing = set(recipe.get("required_metrics", [])) - observed_metrics
        missing.update(set(recipe.get("required_card_types", [])) - observed_types)
        if missing:
            issue(
                "warning",
                "dashboard",
                "workspace_recipe",
                "工作区偏好包含：" + "、".join(sorted(missing)),
            )
    except (TypeError, ValueError, AttributeError):
        issue("warning", "dashboard", "workspace_recipe_format", "请检查工作区配方格式。")
    return violations
