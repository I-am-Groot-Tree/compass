"""CLI entry point for Lesson 29 skill_eval three-way comparison (v0 / v1 / v2).

Run from Compass root:
  uv run --locked --package compass-agent python -m tests.skill_eval.runner \
    --mode offline --out work/skill-eval/offline-report.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .harness import (
    GROUPS,
    EvalGroup,
    evaluate_offline_case,
    load_shipped_skill_manifests,
    load_validated_dataset,
)
from .metrics import (
    DATASET_PATH,
    compare_v1_vs_v2_skill_token_reduction,
    summarize_group,
)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--mode", choices=("offline", "live"), default="offline")
    p.add_argument(
        "--group",
        nargs="+",
        choices=GROUPS,
        default=list(GROUPS),
    )
    p.add_argument("--case", action="append", dest="case_ids")
    p.add_argument("--out", type=Path)
    p.add_argument("--agent-url", default="http://127.0.0.1:8102")
    p.add_argument("--provider-alias", default="gpt-6.1-sol")
    p.add_argument("--tenant-id", default=None)
    p.add_argument("--workspace-id", default=None)
    p.add_argument("--actor-id", default=None)
    p.add_argument("--timeout", type=int, default=300)
    p.add_argument("--concurrency", type=int, default=2)
    p.add_argument("--input-usd-per-million", type=float, default=2.0)
    p.add_argument("--output-usd-per-million", type=float, default=8.0)
    return p


def evaluate_release_gates(
    summaries: dict[str, dict[str, Any]], token_reduction: float | None
) -> dict[str, Any]:
    v2 = summaries.get("v2_progressive")
    if not v2:
        return {"passed": True, "checks": {}}
    eff = v2["effectiveness"]
    perf = v2["performance"]
    checks = {
        "E1_trigger_f1_ge_090": (eff["E1_trigger_f1"] or 0.0) >= 0.90,
        "E1_neg_false_trigger_eq_0": eff["E1_neg_false_trigger_rate"] == 0.0,
        "E2_trajectory_compliance_ge_085": (eff["E2_trajectory_compliance"] or 0.0) >= 0.85,
        "E3_root_cause_mix_recall_ge_088": (eff["E3_root_cause_mix_recall"] or 0.0) >= 0.88,
        "E4_spurious_rejection_eq_100": eff["E4_spurious_rejection_rate"] == 1.0,
        "E5_artifact_integrity_eq_100": eff["E5_artifact_integrity_rate"] == 1.0,
        "P2_single_driver_budget_ge_090": (perf["P2_single_driver_budget_pass_rate"] or 0.0)
        >= 0.90,
        "P3_redundant_call_rate_le_010": (perf["P3_redundant_call_rate"] or 0.0) <= 0.10,
    }
    if token_reduction is not None:
        checks["C1_v1_vs_v2_token_reduction_ge_040"] = token_reduction >= 0.40
    return {"passed": all(checks.values()), "checks": checks}


def run_evaluation(
    *,
    groups: list[EvalGroup] | None = None,
    case_ids: list[str] | None = None,
    input_usd_per_million: float = 2.0,
    output_usd_per_million: float = 8.0,
) -> dict[str, Any]:
    selected_groups = groups or list(GROUPS)
    data = load_validated_dataset()
    manifests = load_shipped_skill_manifests()
    cases = [c for c in data["cases"] if not case_ids or c["id"] in case_ids]
    if not cases:
        raise ValueError("no matching cases selected")

    summaries: dict[str, dict[str, Any]] = {}
    records_by_group: dict[str, list[dict[str, Any]]] = {}

    for group in selected_groups:
        results = [evaluate_offline_case(group, case, manifests) for case in cases]
        summaries[group] = summarize_group(
            results,
            input_usd_per_million=input_usd_per_million,
            output_usd_per_million=output_usd_per_million,
        )
        records_by_group[group] = [asdict(r) for r in results]

    reduction = None
    if "v1_monolithic" in summaries and "v2_progressive" in summaries:
        reduction = compare_v1_vs_v2_skill_token_reduction(
            summaries["v1_monolithic"], summaries["v2_progressive"]
        )

    gates = evaluate_release_gates(summaries, reduction)
    return {
        "report_version": 1,
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset_version": data["dataset_version"],
        "dataset_sha256": hashlib.sha256(DATASET_PATH.read_bytes()).hexdigest(),
        "case_count": len(cases),
        "v1_vs_v2_skill_token_reduction": reduction,
        "release_gates": gates,
        "summaries": summaries,
        "records": records_by_group,
    }


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.mode == "live":
        from concurrent.futures import ThreadPoolExecutor, as_completed

        from .live import evaluate_live_case

        data = load_validated_dataset()
        cases = [c for c in data["cases"] if not args.case_ids or c["id"] in args.case_ids]
        if not cases:
            raise ValueError("no matching cases selected")
        out_path = args.out or Path("work/skill-eval") / (
            datetime.now(UTC).strftime("skill-eval-live-%Y%m%dT%H%M%SZ.json")
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        order_index = {c["id"]: i for i, c in enumerate(cases)}
        by_id: dict[str, tuple[Any, dict[str, Any]]] = {}

        live_group: EvalGroup = args.group[0] if len(args.group) == 1 else "v2_progressive"

        def _run_one(case_obj: dict[str, Any]) -> tuple[str, Any, dict[str, Any]]:
            res, detail = evaluate_live_case(
                case_obj,
                group=live_group,
                agent_url=args.agent_url,
                provider_alias=args.provider_alias,
                tenant_id=args.tenant_id,
                workspace_id=args.workspace_id,
                actor_user_id=args.actor_id,
                timeout_seconds=args.timeout,
            )
            return case_obj["id"], res, detail

        workers = max(1, min(args.concurrency, len(cases)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_run_one, c) for c in cases]
            for fut in as_completed(futs):
                cid, res, detail = fut.result()
                by_id[cid] = (res, detail)
                print(
                    f"[{cid}] {detail['run_status']} {res.latency_ms / 1000:.1f}s | "
                    f"skill={res.skill_activated}({detail['trigger_mode']}) | "
                    f"l3={list(res.l3_refs_read)} | tools={res.tool_calls} | "
                    f"score={res.root_cause_score:.2f} | artifacts={len(detail['artifacts'])}",
                    flush=True,
                )
                ordered_now = [by_id[k] for k in sorted(by_id, key=lambda x: order_index[x])]
                partial = {
                    "report_version": 1,
                    "mode": "live",
                    "group": live_group,
                    "provider_alias": args.provider_alias,
                    "completed_cases": len(ordered_now),
                    "total_cases": len(cases),
                    "records": {live_group: [asdict(r) for r, _ in ordered_now]},
                    "live_details": [d for _, d in ordered_now],
                }
                tmp = out_path.with_suffix(".partial.json")
                tmp.write_text(json.dumps(partial, ensure_ascii=False, indent=2), encoding="utf-8")

        ordered_pairs = [by_id[c["id"]] for c in cases]
        live_results = [r for r, _ in ordered_pairs]
        live_details = [d for _, d in ordered_pairs]
        summary = summarize_group(
            live_results,
            input_usd_per_million=args.input_usd_per_million,
            output_usd_per_million=args.output_usd_per_million,
        )
        summaries = {live_group: summary}
        gates = evaluate_release_gates(summaries, None)
        report = {
            "report_version": 1,
            "mode": "live",
            "group": live_group,
            "provider_alias": args.provider_alias,
            "generated_at": datetime.now(UTC).isoformat(),
            "dataset_version": data["dataset_version"],
            "dataset_sha256": hashlib.sha256(DATASET_PATH.read_bytes()).hexdigest(),
            "case_count": len(cases),
            "v1_vs_v2_skill_token_reduction": None,
            "release_gates": gates,
            "summaries": summaries,
            "records": {live_group: [asdict(r) for r in live_results]},
            "live_details": live_details,
        }
    else:
        report = run_evaluation(
            groups=list(args.group),
            case_ids=args.case_ids,
            input_usd_per_million=args.input_usd_per_million,
            output_usd_per_million=args.output_usd_per_million,
        )
    out_path = args.out or Path("work/skill-eval") / (
        datetime.now(UTC).strftime("skill-eval-%Y%m%dT%H%M%SZ.json")
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp_path.replace(out_path)

    print(
        json.dumps(
            {
                "output": str(out_path),
                "case_count": report["case_count"],
                "v1_vs_v2_skill_token_reduction": report["v1_vs_v2_skill_token_reduction"],
                "release_gates_passed": report["release_gates"]["passed"],
                "v2_effectiveness": report["summaries"]
                .get("v2_progressive", {})
                .get("effectiveness"),
                "v2_cost": report["summaries"].get("v2_progressive", {}).get("cost"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if report["release_gates"]["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
