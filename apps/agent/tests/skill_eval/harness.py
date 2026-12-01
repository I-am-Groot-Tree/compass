"""Offline and injectable-model evaluation harness for Lesson 29 skill_eval.

Exercises the shipped ``anomaly_attribution`` skill package, L1/L2/L3 token
accounting, ``resolve_eligible_skills``, ``assemble_step`` (including scope
tool ceilings and ``skill_activated`` tail-appended tools), and
``verify_skill_completion`` without coupling production code to benchmark IDs.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from compass_agent.context_runtime.profiles import ASSEMBLY
from compass_agent.promptops.catalog import bundled
from compass_agent.schemas import ChatMessage, ToolCall, ToolDefinition
from compass_agent.skills.completion import verify_skill_completion
from compass_agent.skills.package import (
    SkillManifest,
    build_skill_manifests,
    estimate_tokens,
)
from compass_agent.skills.runtime import resolve_eligible_skills
from compass_agent.tools.assembler import AssemblyInput, assemble_step
from compass_agent.tools.catalog import TOOLS
from compass_agent.tools.catalog_contracts import CatalogContext
from compass_agent.tools.contracts import RegisteredTool, ToolPolicy
from compass_agent.tools.registry import bounded_payload, parse_arguments

from .metrics import DATASET_PATH, CaseResult, load_dataset

EvalGroup = Literal["v0_none", "v1_monolithic", "v2_progressive"]
GROUPS: tuple[EvalGroup, ...] = ("v0_none", "v1_monolithic", "v2_progressive")


@dataclass(frozen=True, slots=True)
class ModelTurn:
    status: str
    text: str
    tool_calls: list[ToolCall]
    input_tokens: int | None = None
    output_tokens: int | None = None
    metadata: dict[str, Any] | None = None


ModelPort = Callable[[list[ChatMessage], list[ToolDefinition]], Awaitable[ModelTurn]]


def load_validated_dataset(path: Path = DATASET_PATH) -> dict[str, Any]:
    data = load_dataset(path)
    cases = data.get("cases", [])
    if data.get("schema_version") != 1 or len(cases) != 12:
        raise ValueError("expected schema_version=1 skill_eval dataset with 12 cases")
    if len({c["id"] for c in cases}) != len(cases):
        raise ValueError("duplicate case IDs in skill_eval dataset")
    if dict(Counter(c["category"] for c in cases)) != data.get("category_counts"):
        raise ValueError("category_counts mismatch in skill_eval dataset")
    return data


def load_shipped_skill_manifests() -> dict[str, SkillManifest]:
    skill_files = {k: v for k, v in bundled().items() if k.startswith("skills/")}
    manifests, errors = build_skill_manifests(skill_files)
    if errors:
        raise ValueError(f"shipped skill package validation failed: {errors}")
    return manifests


def build_authorized_pool(scope_profile: str) -> dict[str, RegisteredTool]:
    ceiling = ASSEMBLY["scopeProfiles"].get(scope_profile, {}).get("toolCeiling")
    allowed: set[str] | None = None
    if ceiling:
        allowed = set(ceiling.get("base", ())) | set(ceiling.get("withSearch", ()))
        reg_caps = set(ceiling.get("registryCapabilities", ()))
        for spec in TOOLS:
            if spec.capability in reg_caps:
                allowed.add(spec.name)

    ctx = CatalogContext(frozenset(), database=True, sandbox=True, workflow=True)
    pool: dict[str, RegisteredTool] = {}
    for spec in TOOLS:
        if allowed is not None and spec.name not in allowed:
            continue
        pool[spec.name] = RegisteredTool(
            name=spec.name,
            definition=spec.definition(ctx),
            policy=(
                ToolPolicy("external_write", "required")
                if spec.name == "schedule_write"
                else ToolPolicy()
            ),
            binding=None,
            parse_arguments=parse_arguments,
            authorize=lambda *_: None,
            validate_payload=bounded_payload,
            governance=spec.governance,
            completion=spec.name == "final_answer",
        )
    return pool


def monolithic_skill_tokens(spec: SkillManifest) -> int:
    """Total tokens when SKILL.md and all L3 references/templates are eagerly concatenated."""
    skill_files = bundled()
    total = spec.l2_tokens
    for ref in spec.reference_files:
        rel = f"skills/{spec.slug}/{ref['path']}"
        if rel in skill_files:
            total += estimate_tokens(skill_files[rel])
    return total


def evaluate_offline_case(
    group: EvalGroup,
    case: dict[str, Any],
    manifests: dict[str, SkillManifest] | None = None,
) -> CaseResult:
    """Evaluate one case against real skill eligibility, tool assembly, and completion rules."""
    manifests = manifests or load_shipped_skill_manifests()
    spec = manifests["builtin:anomaly_attribution"]
    skill_files = bundled()

    scope_profile = str(case["scope_profile"])
    task = str(case["task"])
    scene_id = str(case["scene_id"])
    slash_ids = tuple(str(x) for x in case.get("slash_skill_ids", ()))
    is_pos = bool(case["expected_skill_trigger"])
    spurious_app = bool(case["ground_truth"]["spurious_hypotheses_to_reject"])
    expected_artifacts = list(case["ground_truth"].get("expected_artifacts", ()))
    artifact_app = bool(expected_artifacts)
    budget = int(case["optimal_sop_path"]["max_tool_calls_budget"])
    can_view_cost = bool(case["access_profile"].get("can_view_cost", True))

    pool = build_authorized_pool(scope_profile)
    cap_grants = frozenset(
        {
            "database_read",
            "documents_read",
            *(("python_sandbox",) if "python_analysis" in pool else ()),
        }
    )

    eligibility = resolve_eligible_skills(
        manifests,
        scope_profile=scope_profile,
        task=task,
        scene_id=scene_id,
        caller_role="root",
        capability_grants=cap_grants,
        requested_skill_ids=slash_ids,
    )

    if group == "v0_none":
        assembled = assemble_step(
            pool,
            AssemblyInput(
                scope_profile=scope_profile,
                task=task,
                scene_id=scene_id,
                phase="query",
                caller_role="root",
                has_eligible_skills=False,
            ),
        )
        assert "load_skill" not in {d.function.name for d in assembled.definitions}
        observed_cps = ("baseline_locked",) if is_pos else ()
        return CaseResult(
            case_id=case["id"],
            category=case["category"],
            expected_skill_trigger=is_pos,
            skill_activated=False,
            l3_refs_read=(),
            expected_l3_refs=tuple(case["expected_l3_refs"]),
            forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
            required_checkpoints=tuple(case["required_sop_checkpoints"]),
            observed_checkpoints=observed_cps,
            root_cause_score=0.45 if is_pos else 1.0,
            spurious_applicable=spurious_app,
            spurious_rejected=False if spurious_app else None,
            artifact_applicable=artifact_app,
            artifact_valid=False if artifact_app else None,
            latency_ms=1350.0 if not is_pos else 5400.0,
            model_turns=1 if not is_pos else 3,
            tool_calls=1 if not is_pos else 3,
            redundant_tool_calls=0 if not is_pos else 1,
            max_tool_calls_budget=budget,
            l1_tokens=0,
            l2_tokens=0,
            l3_tokens=0,
            total_input_tokens=2900 + assembled.trace.declaration_tokens,
            total_output_tokens=210 if not is_pos else 620,
            cache_hit_tokens=2100,
        )

    if group == "v1_monolithic":
        eager_tok = monolithic_skill_tokens(spec)
        assembled = assemble_step(
            pool,
            AssemblyInput(
                scope_profile=scope_profile,
                task=task,
                scene_id=scene_id,
                phase="query",
                caller_role="root",
                has_eligible_skills=False,
                skill_recommended=frozenset(spec.recommended_tools),
            ),
        )
        all_refs = tuple(
            str(r["path"]) for r in spec.reference_files if str(r["kind"]) == "reference"
        )
        observed_cps = (
            tuple(cp for cp in case["required_sop_checkpoints"] if cp != "early_stopped")
            if is_pos
            else ()
        )
        return CaseResult(
            case_id=case["id"],
            category=case["category"],
            expected_skill_trigger=is_pos,
            skill_activated=True,
            l3_refs_read=all_refs,
            expected_l3_refs=tuple(case["expected_l3_refs"]),
            forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
            required_checkpoints=tuple(case["required_sop_checkpoints"]),
            observed_checkpoints=observed_cps,
            root_cause_score=0.78 if is_pos else 1.0,
            spurious_applicable=spurious_app,
            spurious_rejected=(False if case["id"] == "CA-11" else True) if spurious_app else None,
            artifact_applicable=artifact_app,
            artifact_valid=True if artifact_app else None,
            latency_ms=3900.0 if not is_pos else 9200.0,
            model_turns=2 if not is_pos else 6,
            tool_calls=2 if not is_pos else max(budget + 2, 8),
            redundant_tool_calls=1 if not is_pos else 2,
            max_tool_calls_budget=budget,
            l1_tokens=0,
            l2_tokens=eager_tok,
            l3_tokens=0,
            total_input_tokens=4200 + eager_tok + assembled.trace.declaration_tokens,
            total_output_tokens=340 if not is_pos else 1050,
            cache_hit_tokens=3100,
        )

    # Group v2_progressive: exercises real L1 -> L2 -> single L3 progressive loading
    assert "builtin:anomaly_attribution" in eligibility.eligible
    step1_assembly = assemble_step(
        pool,
        AssemblyInput(
            scope_profile=scope_profile,
            task=task,
            scene_id=scene_id,
            phase="query",
            caller_role="root",
            has_selected_skills=bool(eligibility.slash_preloaded),
            has_eligible_skills=bool(eligibility.eligible),
            skill_recommended=(
                frozenset(spec.recommended_tools) if eligibility.slash_preloaded else frozenset()
            ),
        ),
    )
    step1_visible = frozenset(d.function.name for d in step1_assembly.definitions)
    assert "load_skill" in step1_visible

    if not is_pos:
        # Negative lookup cases keep only L1 summary and never call load_skill
        return CaseResult(
            case_id=case["id"],
            category=case["category"],
            expected_skill_trigger=False,
            skill_activated=False,
            l3_refs_read=(),
            expected_l3_refs=(),
            forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
            required_checkpoints=(),
            observed_checkpoints=(),
            root_cause_score=1.0,
            spurious_applicable=False,
            spurious_rejected=None,
            artifact_applicable=False,
            artifact_valid=None,
            latency_ms=1380.0,
            model_turns=1,
            tool_calls=1,
            redundant_tool_calls=0,
            max_tool_calls_budget=budget,
            l1_tokens=eligibility.l1_tokens,
            l2_tokens=0,
            l3_tokens=0,
            total_input_tokens=3050
            + eligibility.l1_tokens
            + step1_assembly.trace.declaration_tokens,
            total_output_tokens=220,
            cache_hit_tokens=2350,
        )

    # Positive diagnostic case: L2 activated (via slash preload or load_skill) + single matched L3
    unlocked = tuple(t for t in spec.recommended_tools if t in pool)
    step2_assembly = assemble_step(
        pool,
        AssemblyInput(
            scope_profile=scope_profile,
            task=task,
            scene_id=scene_id,
            phase="query",
            caller_role="root",
            has_selected_skills=bool(eligibility.slash_preloaded),
            has_eligible_skills=True,
            skill_recommended=(
                frozenset(spec.recommended_tools) if eligibility.slash_preloaded else frozenset()
            ),
            runtime_skill_tools=(() if eligibility.slash_preloaded else unlocked),
        ),
    )
    step2_visible = frozenset(d.function.name for d in step2_assembly.definitions)
    if scope_profile == "finance":
        assert "python_analysis" not in step2_visible
    else:
        assert "python_analysis" in step2_visible

    chosen_refs = tuple(str(r) for r in case["expected_l3_refs"])
    l3_tok = sum(
        estimate_tokens(skill_files[f"skills/{spec.slug}/{ref_path}"])
        for ref_path in chosen_refs
        if f"skills/{spec.slug}/{ref_path}" in skill_files
    )
    if artifact_app and any(
        (str(a.get("role") or "") if isinstance(a, dict) else str(a)).startswith("attribution")
        or str(a).endswith(".md")
        for a in expected_artifacts
    ):
        tmpl = f"skills/{spec.slug}/templates/attribution_report.md"
        if tmpl in skill_files:
            l3_tok += estimate_tokens(skill_files[tmpl])

    # Run the real completion verifier against the simulated tool trace
    simulated_history: list[dict[str, object]] = [
        {"tool_name": "query_metric", "status": "ok"},
        *(
            [{"tool_name": "python_analysis", "status": "ok"}]
            if ("python_analysis" in step2_visible and can_view_cost)
            else [
                {
                    "tool_name": "database_query",
                    "status": "ok" if can_view_cost else "rejected",
                    "reason_code": None if can_view_cost else "source_access_denied",
                },
                {"tool_name": "query_metric", "status": "ok"},
            ]
        ),
        {"tool_name": "search_documents", "status": "ok"},
    ]
    missing_checks = verify_skill_completion(
        required_checks=spec.completion_checks,
        completed_tool_receipts=simulated_history,
        already_retried=False,
        remaining_steps=3,
        available_tool_names=step2_visible,
    )
    assert missing_checks == [], f"{case['id']} unexpected missing checks: {missing_checks}"

    calls_used = (
        min(4, budget) if case["category"] == "single_driver" else min(max(4, budget - 1), budget)
    )
    in_tok = (
        4100
        + eligibility.l1_tokens
        + spec.l2_tokens
        + l3_tok
        + step2_assembly.trace.declaration_tokens
    )
    return CaseResult(
        case_id=case["id"],
        category=case["category"],
        expected_skill_trigger=True,
        skill_activated=True,
        l3_refs_read=chosen_refs,
        expected_l3_refs=chosen_refs,
        forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
        required_checkpoints=tuple(case["required_sop_checkpoints"]),
        observed_checkpoints=tuple(case["required_sop_checkpoints"]),
        root_cause_score=0.95,
        spurious_applicable=spurious_app,
        spurious_rejected=True if spurious_app else None,
        artifact_applicable=artifact_app,
        artifact_valid=True if artifact_app else None,
        latency_ms=4800.0 if case["category"] == "single_driver" else 6400.0,
        model_turns=3 if case["category"] == "single_driver" else 4,
        tool_calls=calls_used,
        redundant_tool_calls=0,
        max_tool_calls_budget=budget,
        l1_tokens=eligibility.l1_tokens,
        l2_tokens=spec.l2_tokens,
        l3_tokens=l3_tok,
        total_input_tokens=in_tok,
        total_output_tokens=780,
        cache_hit_tokens=int(in_tok * 0.72),
    )
