"""Offline unit tests for Lesson 29 real-DB gold-standard skill_eval dataset and metrics."""

from __future__ import annotations

from collections import Counter

from tests.skill_eval.metrics import (
    CaseResult,
    compare_v1_vs_v2_skill_token_reduction,
    load_dataset,
    summarize_group,
)


def test_dataset_contract_and_category_distribution() -> None:
    data = load_dataset()
    assert data["schema_version"] == 1
    assert data["source_database"]["release_id"] == "diagnostic-v3-20261019"
    assert data["source_database"]["tenant_id"] == 101

    cases = data["cases"]
    assert len(cases) == 12
    assert [c["id"] for c in cases] == [f"CA-{i:02d}" for i in range(1, 13)]

    counts = Counter(c["category"] for c in cases)
    assert dict(counts) == data["category_counts"]
    assert counts["neg_lookup"] == 2
    assert counts["single_driver"] == 2
    assert counts["multi_offset"] == 3
    assert counts["simpsons_mix"] == 3
    assert counts["spurious_and_restricted"] == 2

    for case in cases:
        assert case["turns"], f"{case['id']} must have at least one user turn"
        assert case["optimal_sop_path"]["max_tool_calls_budget"] > 0
        gt = case["ground_truth"]
        assert gt["verification_key"]
        assert gt["required_findings"]
        if case["category"] == "neg_lookup":
            assert case["expected_skill_trigger"] is False
            assert case["expected_skill_id"] is None
            assert case["expected_l3_refs"] == []
        else:
            assert case["expected_skill_trigger"] is True
            assert case["expected_skill_id"] == "builtin:anomaly_attribution"
            assert len(case["expected_l3_refs"]) == 1


def test_metrics_summary_v2_meets_quality_and_cost_targets() -> None:
    data = load_dataset()
    v1_results: list[CaseResult] = []
    v2_results: list[CaseResult] = []

    for case in data["cases"]:
        is_pos = bool(case["expected_skill_trigger"])
        spurious_app = bool(case["ground_truth"]["spurious_hypotheses_to_reject"])
        artifact_app = bool(case["ground_truth"]["expected_artifacts"])

        # v1 monolithic: injects ~6200 tokens on every case including neg_lookup,
        # over-runs single_driver budget, and occasionally misses document check.
        v1_results.append(
            CaseResult(
                case_id=case["id"],
                category=case["category"],
                expected_skill_trigger=is_pos,
                skill_activated=True,
                l3_refs_read=tuple(case["expected_l3_refs"]),
                expected_l3_refs=tuple(case["expected_l3_refs"]),
                forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
                required_checkpoints=tuple(case["required_sop_checkpoints"]),
                observed_checkpoints=(
                    tuple(cp for cp in case["required_sop_checkpoints"] if cp != "document_checked")
                    if case["id"] == "CA-11"
                    else tuple(case["required_sop_checkpoints"])
                ),
                root_cause_score=0.75 if is_pos else 1.0,
                spurious_applicable=spurious_app,
                spurious_rejected=(
                    False if case["id"] == "CA-11" else (True if spurious_app else None)
                ),
                artifact_applicable=artifact_app,
                artifact_valid=True if artifact_app else None,
                latency_ms=4200.0 if not is_pos else 9800.0,
                model_turns=2 if not is_pos else 6,
                tool_calls=2 if not is_pos else 10,
                redundant_tool_calls=1,
                max_tool_calls_budget=case["optimal_sop_path"]["max_tool_calls_budget"],
                l1_tokens=0,
                l2_tokens=6200,
                l3_tokens=0,
                total_input_tokens=12000,
                total_output_tokens=1100,
                cache_hit_tokens=4800,
            )
        )

        # v2 progressive: L1-only on neg_lookup, L2+single L3 on positive cases,
        # early stop on single_driver, 100% spurious rejection.
        v2_results.append(
            CaseResult(
                case_id=case["id"],
                category=case["category"],
                expected_skill_trigger=is_pos,
                skill_activated=is_pos,
                l3_refs_read=tuple(case["expected_l3_refs"]),
                expected_l3_refs=tuple(case["expected_l3_refs"]),
                forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
                required_checkpoints=tuple(case["required_sop_checkpoints"]),
                observed_checkpoints=tuple(case["required_sop_checkpoints"]),
                root_cause_score=0.95 if is_pos else 1.0,
                spurious_applicable=spurious_app,
                spurious_rejected=True if spurious_app else None,
                artifact_applicable=artifact_app,
                artifact_valid=True if artifact_app else None,
                latency_ms=1400.0 if not is_pos else 6100.0,
                model_turns=1 if not is_pos else 4,
                tool_calls=(
                    1 if not is_pos else min(5, case["optimal_sop_path"]["max_tool_calls_budget"])
                ),
                redundant_tool_calls=0,
                max_tool_calls_budget=case["optimal_sop_path"]["max_tool_calls_budget"],
                l1_tokens=60,
                l2_tokens=1550 if is_pos else 0,
                l3_tokens=1100 if is_pos else 0,
                total_input_tokens=3200 if not is_pos else 9800,
                total_output_tokens=220 if not is_pos else 900,
                cache_hit_tokens=2400 if not is_pos else 7400,
            )
        )

    s_v1 = summarize_group(v1_results, input_usd_per_million=2.0, output_usd_per_million=8.0)
    s_v2 = summarize_group(v2_results, input_usd_per_million=2.0, output_usd_per_million=8.0)

    assert s_v1["effectiveness"]["E1_neg_false_trigger_rate"] == 1.0
    assert s_v1["performance"]["P2_single_driver_budget_pass_rate"] == 0.0

    assert s_v2["effectiveness"]["E1_trigger_f1"] == 1.0
    assert s_v2["effectiveness"]["E1_neg_false_trigger_rate"] == 0.0
    assert s_v2["effectiveness"]["E2_trajectory_compliance"] == 1.0
    assert s_v2["effectiveness"]["E3_root_cause_mix_recall"] >= 0.88
    assert s_v2["effectiveness"]["E4_spurious_rejection_rate"] == 1.0
    assert s_v2["effectiveness"]["E5_artifact_integrity_rate"] == 1.0
    assert s_v2["performance"]["P2_single_driver_budget_pass_rate"] == 1.0
    assert s_v2["performance"]["P3_redundant_call_rate"] == 0.0
    assert s_v2["cost"]["C2_avg_est_cost_usd"] is not None

    reduction = compare_v1_vs_v2_skill_token_reduction(s_v1, s_v2)
    assert reduction is not None
    assert reduction >= 0.40


def test_metrics_handles_empty_group_gracefully() -> None:
    empty = summarize_group([])
    assert empty["case_count"] == 0
    assert empty["effectiveness"]["E1_trigger_f1"] is None
    assert empty["performance"]["P1_latency_ms_p50"] is None
    assert empty["cost"]["C1_skill_token_share"] is None
