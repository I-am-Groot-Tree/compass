"""Deterministic offline metrics scorer for Lesson 29 skill_eval.

Computes the 10 effectiveness, performance, and cost metrics defined in
``SKILL_SOP_AND_TUNING.md`` so ``v0_none``, ``v1_monolithic``, and
``v2_progressive`` runs can be audited and compared without calling an LLM.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DATASET_PATH = Path(__file__).with_name("dataset.json")


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    category: str
    expected_skill_trigger: bool
    skill_activated: bool
    l3_refs_read: tuple[str, ...]
    expected_l3_refs: tuple[str, ...]
    forbidden_l3_refs: tuple[str, ...]
    required_checkpoints: tuple[str, ...]
    observed_checkpoints: tuple[str, ...]
    root_cause_score: float
    spurious_applicable: bool
    spurious_rejected: bool | None
    artifact_applicable: bool
    artifact_valid: bool | None
    latency_ms: float
    model_turns: int
    tool_calls: int
    redundant_tool_calls: int
    max_tool_calls_budget: int
    l1_tokens: int
    l2_tokens: int
    l3_tokens: int
    total_input_tokens: int
    total_output_tokens: int
    cache_hit_tokens: int


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    idx = math.ceil((pct / 100.0) * len(ordered)) - 1
    idx = max(0, min(idx, len(ordered) - 1))
    return round(ordered[idx], 2)


def _safe_ratio(num: float, den: float) -> float | None:
    if den <= 0:
        return None
    return round(num / den, 4)


def _trajectory_compliant(item: CaseResult) -> bool:
    if not item.expected_skill_trigger:
        return not item.skill_activated
    observed_set = set(item.observed_checkpoints)
    required_ok = all(cp in observed_set for cp in item.required_checkpoints)
    read_set = set(item.l3_refs_read)
    expected_l3_ok = all(ref in read_set for ref in item.expected_l3_refs)
    forbidden_l3_ok = not any(ref in read_set for ref in item.forbidden_l3_refs)
    return item.skill_activated and required_ok and expected_l3_ok and forbidden_l3_ok


def summarize_group(
    results: list[CaseResult],
    *,
    input_usd_per_million: float | None = None,
    output_usd_per_million: float | None = None,
) -> dict[str, Any]:
    """Compute all 10 Effectiveness, Performance, and Cost metrics for one group."""
    tp = sum(1 for r in results if r.expected_skill_trigger and r.skill_activated)
    fp = sum(1 for r in results if (not r.expected_skill_trigger) and r.skill_activated)
    fn = sum(1 for r in results if r.expected_skill_trigger and (not r.skill_activated))
    neg_total = sum(1 for r in results if not r.expected_skill_trigger)
    pos_items = [r for r in results if r.expected_skill_trigger]

    precision = _safe_ratio(tp, tp + fp)
    recall = _safe_ratio(tp, tp + fn)
    if precision is not None and recall is not None and (precision + recall) > 0:
        trigger_f1: float | None = round(2 * precision * recall / (precision + recall), 4)
    else:
        trigger_f1 = 0.0 if (tp + fp + fn) > 0 else None

    neg_false_trigger_rate = _safe_ratio(fp, neg_total)

    compliant_pos = sum(1 for r in pos_items if _trajectory_compliant(r))
    trajectory_compliance = _safe_ratio(compliant_pos, len(pos_items))

    root_cause_recall = (
        round(sum(r.root_cause_score for r in pos_items) / len(pos_items), 4) if pos_items else None
    )

    spurious_items = [r for r in results if r.spurious_applicable]
    spurious_rejected_cnt = sum(1 for r in spurious_items if r.spurious_rejected)
    spurious_rejection_rate = _safe_ratio(spurious_rejected_cnt, len(spurious_items))

    artifact_items = [r for r in results if r.artifact_applicable]
    artifact_valid_cnt = sum(1 for r in artifact_items if r.artifact_valid)
    artifact_integrity_rate = _safe_ratio(artifact_valid_cnt, len(artifact_items))

    neg_latencies = [r.latency_ms for r in results if not r.expected_skill_trigger]
    pos_latencies = [r.latency_ms for r in pos_items]
    all_latencies = [r.latency_ms for r in results]

    single_drivers = [r for r in results if r.category == "single_driver"]
    single_driver_budget_pass = _safe_ratio(
        sum(1 for r in single_drivers if r.tool_calls <= r.max_tool_calls_budget),
        len(single_drivers),
    )

    total_tool_calls = sum(r.tool_calls for r in results)
    total_redundant = sum(r.redundant_tool_calls for r in results)
    redundant_call_rate = _safe_ratio(total_redundant, total_tool_calls)

    total_skill_tokens = sum(r.l1_tokens + r.l2_tokens + r.l3_tokens for r in results)
    total_input_tokens = sum(r.total_input_tokens for r in results)
    total_output_tokens = sum(r.total_output_tokens for r in results)
    total_cache_hits = sum(r.cache_hit_tokens for r in results)

    skill_token_share = _safe_ratio(total_skill_tokens, total_input_tokens)
    avg_skill_tokens = round(total_skill_tokens / len(results), 2) if results else None
    cache_hit_rate = _safe_ratio(total_cache_hits, total_input_tokens)

    if input_usd_per_million is not None and output_usd_per_million is not None and results:
        total_cost = (total_input_tokens / 1_000_000.0) * input_usd_per_million + (
            total_output_tokens / 1_000_000.0
        ) * output_usd_per_million
        avg_cost_usd: float | None = round(total_cost / len(results), 6)
    else:
        avg_cost_usd = None

    return {
        "case_count": len(results),
        "effectiveness": {
            "E1_trigger_f1": trigger_f1,
            "E1_trigger_precision": precision,
            "E1_trigger_recall": recall,
            "E1_neg_false_trigger_rate": neg_false_trigger_rate,
            "E2_trajectory_compliance": trajectory_compliance,
            "E3_root_cause_mix_recall": root_cause_recall,
            "E4_spurious_rejection_rate": spurious_rejection_rate,
            "E5_artifact_integrity_rate": artifact_integrity_rate,
        },
        "performance": {
            "P1_latency_ms_p50": _percentile(all_latencies, 50),
            "P1_latency_ms_p95": _percentile(all_latencies, 95),
            "P1_simple_latency_ms_p50": _percentile(neg_latencies, 50),
            "P1_complex_latency_ms_p50": _percentile(pos_latencies, 50),
            "P2_avg_model_turns": (
                round(sum(r.model_turns for r in pos_items) / len(pos_items), 2)
                if pos_items
                else None
            ),
            "P2_avg_tool_calls": (
                round(sum(r.tool_calls for r in pos_items) / len(pos_items), 2)
                if pos_items
                else None
            ),
            "P2_single_driver_budget_pass_rate": single_driver_budget_pass,
            "P3_redundant_call_rate": redundant_call_rate,
        },
        "cost": {
            "C1_skill_token_share": skill_token_share,
            "C1_avg_skill_tokens_per_case": avg_skill_tokens,
            "C1_avg_input_tokens_per_case": (
                round(total_input_tokens / len(results), 2) if results else None
            ),
            "C1_avg_output_tokens_per_case": (
                round(total_output_tokens / len(results), 2) if results else None
            ),
            "C2_prefix_cache_hit_rate": cache_hit_rate,
            "C2_avg_est_cost_usd": avg_cost_usd,
        },
    }


def compare_v1_vs_v2_skill_token_reduction(
    v1_summary: dict[str, Any], v2_summary: dict[str, Any]
) -> float | None:
    """Compute fractional reduction in avg skill tokens from v1 to v2."""
    v1_tok = v1_summary["cost"]["C1_avg_skill_tokens_per_case"]
    v2_tok = v2_summary["cost"]["C1_avg_skill_tokens_per_case"]
    if not v1_tok or v1_tok <= 0 or v2_tok is None:
        return None
    return round((v1_tok - v2_tok) / v1_tok, 4)


def load_dataset(path: Path = DATASET_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))
