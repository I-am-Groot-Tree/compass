"""Compile layout intent and authorized result rows into reusable dashboard datasets."""

import json
import re
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

ASSETS = Path(__file__).resolve().parents[1] / "assets"
CARD_SPANS = json.loads((ASSETS / "component-catalog.json").read_text())
METRIC_RECIPES = json.loads((ASSETS / "metric-recipes.json").read_text())
DAILY_AVERAGE = (
    r"日均|日平均|平均每日|每日平均|(?:average|avg)\.?\s+daily|daily\s+(?:average|avg)\b"
)
DEFAULTS = json.loads((ASSETS / "templates/default.json").read_text())


def as_number(value):
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return number if number.is_finite() else None


def json_numbers(values):
    return {
        key: (None if v is None else int(v) if v == v.to_integral() else float(v))
        for key, v in values.items()
    }


def iso_day(value):
    try:
        return date.fromisoformat(str(value)[:10]).isoformat()
    except ValueError:
        return None


# A closing balance (unlike a flow) must not be added across dates.
BALANCE_METRICS = {
    "stock",
    "stock_qty",
    "stock_units",
    "inventory",
    "inventory_qty",
    "inventory_units",
    "on_hand",
    "on_hand_qty",
    "on_hand_units",
    "stock_on_hand",
    "stock_balance",
    "available_stock",
    "available_qty",
    "closing_balance",
    "库存",
    "库存量",
    "库存数量",
    "可售库存",
    "期末余额",
}
ENTITY_KEYS = {
    "sku",
    "sku_id",
    "sku_code",
    "item_id",
    "product_id",
    "order_id",
    "商品编码",
    "商品编号",
}


def requested_days(question):
    # Read an explicit, unambiguous duration when the planner omitted this optional parameter.
    matches = re.findall(
        r"(?<![月每隔\d])(\d{1,4})\s*(?:天|日)(?![期号])|(?:last|past)\s+(\d{1,4})\s+days?\b",
        question,
        re.I,
    )
    spans = {int(zh or en) for zh, en in matches}
    return next(iter(spans)) if len(spans) == 1 else None


def alternation(words):
    return "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))


def requested(question, pattern):
    for match in re.finditer(pattern, question, re.I):
        if not re.search(
            r"(?:无需|不要|不必|不用|不需要|不|without|omit)\s*(?:展示|计算|添加|显示|使用)?\s*$",
            question[: match.start()],
            re.I,
        ):
            return True
    return False


def metric_aliases(metrics):
    names = {col.casefold(): col for col in metrics}
    for aliases in METRIC_RECIPES["measures"].values():
        # A business alias must identify exactly one returned measure.
        matches = {names[a.casefold()] for a in aliases if a.casefold() in names}
        if len(matches) == 1:
            for a in aliases:
                names.setdefault(a.casefold(), next(iter(matches)))
    return names


def complete_ratio_formulas(question, metrics, declared):
    """Resolve the user's named definitions before considering workspace or package defaults."""
    ratios = dict(declared)
    labels, replacements, unavailable = {}, {}, []
    if not question:
        return ratios, labels, replacements, unavailable

    aliases = metric_aliases(metrics)
    rules = METRIC_RECIPES["ratios"]
    canonical = {
        alias.casefold(): key for key, rule in rules.items() for alias in [key, *rule["aliases"]]
    }
    known = set(canonical) | {key.casefold() for key in declared}
    names = alternation(known) if known else r"(?!)"
    assignment = re.compile(
        rf"(?<![a-z0-9_])(?P<name>{names}|[a-z_][a-z0-9_]*)\s*"
        r"(?:口径|定义|计算方式)?\s*(?:是|为|等于|=|：|:)\s*",
        re.I,
    )
    definitions = {}
    # A comma can separate a single metric request from its stated calculation.
    single_metric = re.compile(rf"\s*(?:请)?(?:展示|显示|计算|查看)?\s*({names})(?:指标)?\s*", re.I)
    qualification = re.compile(r"\s*(?:口径以(.+?)为准|(?:口径)?按(.+?)计算)\s*")
    for sentence in re.split(r"[。；;\n！？!?]|\.(?=\s|$)", question):
        previous_name = None
        for part in re.split(r"[，,]", sentence):
            qualified = qualification.fullmatch(part)
            if previous_name and qualified:
                definitions[previous_name] = (qualified[1] or qualified[2]).strip()
            named = single_metric.fullmatch(part)
            previous_name = (
                canonical.get(named[1].casefold(), named[1].casefold()) if named else None
            )
            for match in assignment.finditer(part):
                name = match["name"].casefold()
                expression = re.split(
                    r"\s*的(?:趋势|变化|走势|看板|对比)|\s+(?:and show|as a chart)\b",
                    part[match.end() :],
                    maxsplit=1,
                    flags=re.I,
                )[0].strip()
                if name in known or re.search(r"/|÷|除以", expression):
                    definitions[canonical.get(name, name)] = expression

    for key in dict.fromkeys([*definitions, *rules]):
        rule = rules.get(key, {})
        if key not in definitions and not requested(question, alternation(rule["aliases"])):
            continue
        synonyms = {alias for alias, dest in canonical.items() if dest == key} | {key}
        previous = [name for name in ratios if name.casefold() in synonyms]
        if key in definitions:
            # Resolve both entire operands, including identifier suffixes, before keeping any alias.
            operands = re.split(r"/|÷|除以", definitions[key])
            parts = []
            for operand in operands:
                word = re.sub(r"\s*(?:合计|总和)$", "", operand.strip()).strip()
                wrapped = re.fullmatch(r"sum\s*\(\s*([^()]+?)\s*\)", word, re.I)
                parts.append(aliases.get((wrapped[1] if wrapped else word).casefold()))
            for old in previous:
                del ratios[old]
            output_key = key
        elif previous:
            output_key = previous[0]
            parts = ratios[output_key]
        else:
            measures = METRIC_RECIPES["measures"]
            parts = [
                next((aliases[a] for a in measures[rule[r]] if a in aliases), None)
                for r in ("numerator", "denominator")
            ]
            output_key = next((name for name, pair in ratios.items() if pair == parts), key)
        valid = len(parts) == 2 and all(part in metrics for part in parts) and key not in metrics
        if valid:
            ratios[output_key] = parts
            labels[output_key] = rule.get("label", key)
        elif key in definitions:
            unavailable.append(key)
        if key in definitions:
            for alias in synonyms:
                replacements[alias] = output_key if valid else None
    return ratios, labels, replacements, unavailable


def normalize_formula_cards(cards, bindings):
    if not cards:
        return []
    normalized = []
    for card in cards:
        change = bindings.get(card.get("dataset_id"), {}).get("ratio_replacements", {})
        keys = keys_for_card(card)
        if change and keys:
            valid = [val for key in keys if (val := change.get(key.casefold(), key))]
            if not valid:
                continue
            card["metric_keys"] = list(dict.fromkeys(valid))
            if "metrics" in card:
                card["metrics"] = [
                    {**m, "key": v}
                    for m in card["metrics"]
                    if (v := change.get(m["key"].casefold(), m["key"]))
                ]
        normalized.append(card)
    return normalized


def keys_for_card(card):
    return card.get("metric_keys") or [m["key"] for m in card.get("metrics", [])]


def has_kpi(cards, metric, *, average=False):
    return any(
        c.get("type") == "kpi_card"
        and metric in keys_for_card(c)
        and (
            not average
            or c.get("reduce") == "avg"
            or re.search(DAILY_AVERAGE, c.get("title", ""), re.I)
            or any(
                m.get("key") == metric and m.get("reduce") == "avg" for m in c.get("metrics", [])
            )
        )
        for c in cards
    )


def mentioned_keys(text, aliases):
    if not aliases:
        return []
    pattern = rf"(?<![a-z0-9_])({alternation(aliases)})(?![a-z0-9_])"
    return [(m, aliases[m[0].casefold()]) for m in re.finditer(pattern, text, re.I)]


def fill_requested_cards(cards, bindings, question):
    if not question:
        return
    for dataset, binding in bindings.items():
        if binding["kind"] != "timeseries_cube":
            continue
        existing = [c for c in cards if c.get("dataset_id") == dataset]
        labels = binding.get("requested_ratio_labels", {})
        for metric, label in labels.items():
            if not has_kpi(existing, metric):
                cards.append(
                    {
                        "type": "kpi_card",
                        "dataset_id": dataset,
                        "title": label,
                        "metric_keys": [metric],
                        "metrics": [{"key": metric, "label": label, "unit": "%"}],
                    }
                )
        aliases = metric_aliases(binding["metrics"])
        aliases.update({k.casefold(): k for k in binding["ratios"]})
        aliases.update({label.casefold(): key for key, label in labels.items()})
        mentions = mentioned_keys(question, aliases)
        for clause in re.split(r"[。；;！？!?\n]", question):
            if not requested(clause, r"双轴|双纵轴|dual[- ]axis"):
                continue
            axis = list(dict.fromkeys(key for _, key in mentioned_keys(clause, aliases)))
            if len(axis) != 2 and len(labels) == 1:
                ratio = next(iter(labels))
                axis = [binding["ratios"][ratio][1], ratio]
            if len(axis) == 2 and not any(
                c.get("type") == "dual_axis_combo" and set(axis) <= set(keys_for_card(c))
                for c in existing
            ):
                combo = {
                    "type": "dual_axis_combo",
                    "dataset_id": dataset,
                    "metric_keys": axis,
                    "title": " 与 ".join(labels.get(k, k) for k in axis) + "趋势",
                    "metrics": [
                        {
                            "key": k,
                            "label": labels.get(k, k),
                            "unit": "%" if k in binding["ratios"] else "",
                        }
                        for k in axis
                    ],
                }
                cards.append(combo)
                existing.append(combo)
        if not requested(question, DAILY_AVERAGE):
            continue
        selected = {
            key
            for match, key in mentions
            if re.search(rf"(?:{DAILY_AVERAGE})\s*(?:的)?\s*$", question[: match.start()], re.I)
            or re.match(rf"\s*(?:的)?\s*(?:{DAILY_AVERAGE})", question[match.end() :], re.I)
        }
        if not selected:
            only = {key for _, key in mentions} or set(binding["metrics"])
            if len(only) == 1:
                selected = only
        for metric in sorted(selected):
            if not has_kpi(existing, metric, average=True):
                cards.append(
                    {
                        "type": "kpi_card",
                        "dataset_id": dataset,
                        "title": "日均 " + labels.get(metric, metric),
                        "reduce": "avg",
                        "metric_keys": [metric],
                    }
                )


def compile_dataset(key, binding, source, today, question, learned_ratios):
    columns = source["columns"]
    rows = [
        dict(row) if isinstance(row, dict) else dict(zip(columns, row, strict=True))
        for row in source["rows"]
    ]
    first = {
        col: next((row.get(col) for row in rows if row.get(col) not in (None, "")), None)
        for col in columns
    }
    day = binding.get("date_column") or next(
        (col for col in columns if iso_day(first.get(col))), None
    )
    metrics = binding.get("metrics")
    if metrics is None:
        metrics = [
            col
            for col in columns
            if col != day
            and as_number(first.get(col)) is not None
            and not col.endswith(("_id", "_code"))
            and col.casefold() not in ENTITY_KEYS
        ]
    dims = binding.get("dimensions", [col for col in columns if col != day and col not in metrics])
    binding["omitted_dimensions"] = [col for col in dims if col not in columns]
    dims = [col for col in dims if col in columns]
    balances = any(col.casefold() in BALANCE_METRICS for col in metrics)
    entity_detail = any(col.casefold() in ENTITY_KEYS for col in dims)
    kind = binding.get("kind") or (
        "timeseries_cube"
        if day and metrics and not (balances or entity_detail)
        else "snapshot_table"
    )
    if kind == "timeseries_cube" and (
        balances or binding.get("measure_type") in {"balance", "non_additive"}
    ):
        raise ValueError(
            f"{key} 含跨日不可加的余额或非可加指标。"
            "请用 snapshot_table 保留最近一日完整明细，只在当日内排名；销售流量用另一份时间序列。"
        )
    if kind not in DEFAULTS or any(col not in columns for col in metrics if rows):
        raise ValueError(f"{key} 的形态或列名无效，请按查询返回的列调整 datasets。")
    declared = {
        k: pair
        for k, pair in learned_ratios.items()
        if isinstance(pair, list) and len(pair) == 2 and all(p in metrics for p in pair)
    }
    declared.update(binding.get("ratios", {}))
    ratios, labels, replacements, unavailable = complete_ratio_formulas(question, metrics, declared)
    binding["ratio_replacements"] = replacements
    binding["unavailable_ratios"] = unavailable
    if labels:
        binding["requested_ratio_labels"] = labels
    if not all(
        isinstance(parts, list) and len(parts) == 2 and all(p in metrics for p in parts)
        for parts in ratios.values()
    ):
        raise ValueError(f"{key} 的比率需要两个获准的基础度量。")
    binding.update(
        kind=kind,
        date_column=day,
        metrics=metrics,
        dimensions=dims,
        ratios=ratios,
        retention_days=max(1, min(365, int(binding.get("retention_days", 90)))),
    )
    if kind == "snapshot_table":
        if day not in columns:
            # A source may already select one as-of day without projecting a date.
            day = None
        fallback_date = iso_day(source.get("as_of_date")) or today
        binding["date_basis"] = (
            "column"
            if day
            else ("source_as_of" if iso_day(source.get("as_of_date")) else "query_date")
        )
        binding["snapshot_total_metrics"] = [m for m in metrics if m.casefold() in BALANCE_METRICS]
        dated_rows = [(iso_day(row.get(day)) if day else fallback_date, row) for row in rows]
        as_of = max((d for d, _ in dated_rows if d), default=today)
        latest = [row for d, row in dated_rows if d == as_of]
        return (
            [],
            [
                {
                    "dataset_id": key,
                    "as_of_date": as_of,
                    "rows": latest,
                    "schema": columns,
                }
            ]
            if latest
            else [],
        )
    if not day or not metrics:
        raise ValueError(f"{key} 的时间序列需要日期列与可加度量列。")
    groups = {}
    for row in rows:
        dt = iso_day(row.get(day))
        if not dt:
            raise ValueError(f"{key} 的 {day} 包含无效日期。")
        values = tuple(str(row[col]) for col in dims)
        bucket = groups.setdefault((dt, values), defaultdict(Decimal))
        for col in metrics:
            number = as_number(row[col])
            if number is None and row[col] not in (None, ""):
                raise ValueError(f"{key} 的度量 {col} 含非数值。")
            bucket[col] += number or 0
    points = [
        {
            "dataset_id": key,
            "stat_date": dt,
            "dims": dict(zip(dims, values, strict=True)),
            "metrics": json_numbers(numbers),
        }
        for (dt, values), numbers in sorted(groups.items())
    ]
    return points, []


def summary_for_window(dataset_points, binding, start, end):
    by_day = defaultdict(lambda: defaultdict(Decimal))
    for point in dataset_points:
        if start <= point["stat_date"] <= end:
            day = by_day[point["stat_date"]]
            for k, value in point["metrics"].items():
                day[k] += Decimal(str(value))
    if not by_day:
        return {}, {}
    totals = defaultdict(Decimal)
    for day in by_day.values():
        for k, value in day.items():
            totals[k] += value
    averages = {k: value / len(by_day) for k, value in totals.items()}
    derived_totals = {}
    derived_averages = {}
    for k, (n, d) in binding["ratios"].items():
        derived_totals[k] = totals[n] / totals[d] if totals[d] else None
        daily_ratios = [day[n] / day[d] for day in by_day.values() if day[d]]
        derived_averages[k] = (
            sum(daily_ratios, Decimal()) / len(daily_ratios) if daily_ratios else None
        )
    return json_numbers({**totals, **derived_totals}), json_numbers(
        {**averages, **derived_averages}
    )


def card_metrics(card, keys, binding, totals, averages, warnings):
    default_reduce = card.get("reduce", "sum")
    if default_reduce not in {"sum", "avg"}:
        raise ValueError(f"{card['card_id']} 的 reduce 请选择 sum 或 avg。")
    supplied = {m["key"]: m for m in card.get("metrics", [])}
    card["metrics"] = [
        {"key": k, "label": k, "unit": "%" if k in binding["ratios"] else "", **supplied.get(k, {})}
        for k in keys
    ]
    values, reductions = {}, set()
    for metric in card["metrics"]:
        key = metric["key"]
        reduction = metric.get("reduce", default_reduce)
        if reduction not in {"sum", "avg"}:
            raise ValueError(f"{key} 的 reduce 请选择 sum 或 avg。")
        label = metric.get("label", "")
        if len(keys) == 1:
            label = label + " " + card.get("title", "")
        if (
            card["type"] == "kpi_card"
            and binding["kind"] == "timeseries_cube"
            and key in binding["metrics"]
            and reduction != "avg"
            and re.search(
                DAILY_AVERAGE,
                label,
                re.I,
            )
        ):
            reduction = "avg"
            metric["reduce"] = "avg"
            warnings.append(
                {
                    "severity": "warning",
                    "target_id": card["card_id"],
                    "rule_code": "daily_average_normalized",
                    "fix": "指标标题指定日均，已按选中日期逐日汇总后求均值。",
                }
            )
        reductions.add(reduction)
        resolved = averages if reduction == "avg" else totals
        if key in resolved:
            values[key] = resolved[key]
    if card["type"] == "kpi_card":
        card["reduce"] = reductions.pop() if len(reductions) == 1 else default_reduce
    return values


def compile_bundle(data):
    params, sources = data["params"], data["datasets"]
    if not sources:
        raise ValueError("请先查询业务数据，再传入本轮返回的 source_query_ids。")
    question = data.get("request_text", "")
    category = params.get("category", "overview")
    if category not in {"overview", "channels", "inventory", "custom"}:
        category = "custom"
    try:
        recipe = json.loads(data.get("learned", {}).get("dashboard_recipes.json", "{}")).get(
            category, {}
        )
    except (ValueError, AttributeError):
        recipe = {}
    if not isinstance(recipe, dict):
        recipe = {}
    bindings = params.get("datasets") or {
        f"dataset_{i}": {"source_query_id": ref} for i, ref in enumerate(sources, 1)
    }
    points, snapshots, dates, filters = [], [], [], []
    for key, binding in bindings.items():
        ref = binding.get("source_query_id") or (next(iter(sources)) if len(sources) == 1 else None)
        if ref not in sources:
            raise ValueError(f"{key} 需要本轮授权的 source_query_id。")
        binding["source_query_id"] = ref
        learned_ratios = recipe.get("ratios", {})
        pts, snaps = compile_dataset(
            key,
            binding,
            sources[ref],
            data["as_of_date"],
            question,
            learned_ratios if isinstance(learned_ratios, dict) else {},
        )
        points.extend(pts)
        snapshots.extend(snaps)
        filters.extend(binding["dimensions"])
        dates.extend(p["stat_date"] for p in pts)
        dates.extend(s["as_of_date"] for s in snaps)
    if not dates:
        raise ValueError("所选数据集没有可展示的数据，请调整查询时段或条件。")
    end, earliest = max(dates), min(dates)
    start = earliest
    window_days = params.get("default_window_days")
    if window_days is None:
        window_days = requested_days(data.get("request_text", ""))
    if window_days is not None:
        if type(window_days) is not int or window_days < 1:
            raise ValueError("default_window_days 需要正整数天数。")
        end_day = date.fromisoformat(end)
        start = (
            end_day - timedelta(days=min(window_days - 1, end_day.toordinal() - 1))
        ).isoformat()
    summary, averages = {}, {}
    for key, binding in bindings.items():
        selected = (p for p in points if p["dataset_id"] == key)
        summary[key], averages[key] = summary_for_window(selected, binding, start, end)
    snapshot_info = {}
    for snapshot in snapshots:
        key = snapshot["dataset_id"]
        metrics = bindings[key]["metrics"]
        rows = snapshot["rows"]
        rank_by = metrics[0] if metrics else None
        ranked = (
            sorted(rows, key=lambda row: as_number(row.get(rank_by)) or Decimal(0), reverse=True)
            if rank_by
            else rows
        )
        snapshot_info[key] = {
            "as_of_date": snapshot["as_of_date"],
            "row_count": len(rows),
            "rank_by": rank_by,
            "top_rows": ranked[:3],
        }
        for col in bindings[key]["snapshot_total_metrics"]:
            observed = [v for row in rows if (v := as_number(row.get(col))) is not None]
            summary[key].update(json_numbers({col: sum(observed, Decimal()) if observed else None}))
    card_values, warnings = {}, []
    for key, binding in bindings.items():
        if missing := binding["unavailable_ratios"]:
            warnings.append(
                {
                    "severity": "warning",
                    "target_id": key,
                    "rule_code": "unavailable_formula",
                    "fix": "当前查询无法按指定分子和分母计算：" + "、".join(missing),
                }
            )
    cards = normalize_formula_cards(params.get("cards"), bindings) or [
        {
            "dataset_id": key,
            "type": chart,
            "metric_keys": (binding["metrics"] if chart == "kpi_card" else binding["metrics"][:3]),
        }
        for key, binding in bindings.items()
        for chart in DEFAULTS[binding["kind"]]
    ]
    fill_requested_cards(cards, bindings, question)
    required = recipe.get("required_metrics", [])
    chart_types = recipe.get("required_card_types", [])
    if isinstance(required, list) and isinstance(chart_types, list):
        for key, binding in bindings.items():
            available = [*binding["metrics"], *binding["ratios"]]
            for metric in required:
                if metric in available and not any(
                    c["type"] == "kpi_card"
                    and c["dataset_id"] == key
                    and metric in c.get("metric_keys", [])
                    for c in cards
                ):
                    cards.append({"type": "kpi_card", "dataset_id": key, "metric_keys": [metric]})
            for kind in chart_types:
                if kind in CARD_SPANS and available and not any(c["type"] == kind for c in cards):
                    keys = list(dict.fromkeys([k for k in required if k in available] + available))
                    cards.append({"type": kind, "dataset_id": key, "metric_keys": keys[:2]})
    ids = set()
    for i, card in enumerate(cards, 1):
        kind = card["type"]
        if kind not in CARD_SPANS or card["dataset_id"] not in bindings:
            raise ValueError(f"第 {i} 张卡片的类型或数据集无效。")
        b = bindings[card["dataset_id"]]
        if kind == "ranking_table" and b["kind"] == "timeseries_cube":
            dims = b["dimensions"]
            if "group_by" in card and card["group_by"] not in dims:
                card.pop("group_by")
            if len(dims) == 1:
                card.setdefault("group_by", dims[0])
        card.setdefault("card_id", f"card_{i}")
        if card["card_id"] in ids:
            raise ValueError("卡片标识必须唯一。")
        ids.add(card["card_id"])
        keys = card.setdefault(
            "metric_keys", [m["key"] for m in card.get("metrics", [])] or b["metrics"]
        )
        if set(keys) - set(b["metrics"]) - set(b["ratios"]):
            raise ValueError(f"{card['card_id']} 引用了查询中缺失的度量。")
        card_values[card["card_id"]] = card_metrics(
            card, keys, b, summary[card["dataset_id"]], averages[card["dataset_id"]], warnings
        )
        labels = " / ".join(m.get("label", m["key"]) for m in card["metrics"])
        card.setdefault("title", labels or card["dataset_id"])
        card["span"] = min(12, max(1, int(card.get("span", CARD_SPANS[kind]))))
    return {
        "title": str(params.get("title") or "经营看板")[:160],
        "category": category,
        "spec_json": {
            "spec_version": "1.0",
            "cards": cards,
            "filters": list(dict.fromkeys(filters)),
            "date_range": {"start": start, "end": end},
            "available_date_range": {"start": earliest, "end": end},
            **({"default_window_days": window_days} if window_days else {}),
        },
        "bindings_json": {"datasets": bindings},
        "points": points,
        "snapshots": snapshots,
        "snapshot_preview": snapshot_info,
        "normalization_warnings": warnings,
        "summary_json": summary,
        "card_values": card_values,
        "report_markdown": params.get("report_markdown", ""),
    }


if __name__ == "__main__":
    try:
        bundle = compile_bundle(globals()["data"])
        result = {
            "bundle": bundle,
            "preview": {
                "title": bundle["title"],
                "summary": bundle["summary_json"],
                "card_values": bundle["card_values"],
                "snapshots": bundle["snapshot_preview"],
                "date_range": bundle["spec_json"]["date_range"],
            },
        }
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        result = {
            "violations": [
                {
                    "severity": "blocking",
                    "rule_code": "invalid_dataset",
                    "target_id": "datasets",
                    "fix": str(exc)[:200],
                }
            ]
        }
