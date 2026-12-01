"""Bounded at-most-once completion check before final_answer acceptance."""

from __future__ import annotations

import asyncio
from typing import Any

from compass_agent.context_runtime.source_access import read_private, upsert_private
from compass_agent.execution_context import execution_path
from compass_agent.skills.package import load_generation_manifests
from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected

CHECK_LABELS: dict[str, str] = {
    "metric_baseline_locked": (
        "尚未调用 resolve_semantics / query_metric 或 database_query 锁定异动指标口径与基线数值"
    ),
    "multidimensional_or_mix_decomposed": (
        "尚未执行多维下钻或通过 python_analysis 分离纯率效应与结构移位效应（且无权限受限回执）"
    ),
    "cross_source_document_checked": (
        "尚未调用 search_documents 核查同期业务规则、调价或供应链公告（排除伪相关干扰）"
    ),
}


def verify_skill_completion(
    *,
    required_checks: tuple[str, ...],
    completed_tool_receipts: list[dict[str, object]],
    already_retried: bool,
    remaining_steps: int,
    available_tool_names: frozenset[str],
) -> list[str]:
    """Return missing check codes; raise bounded ActionableToolRejected at most once per Run."""
    if not required_checks or already_retried or remaining_steps <= 1:
        return []

    called_ok = {
        str(r.get("tool_name") or "")
        for r in completed_tool_receipts
        if r.get("status") in {"ok", "empty"}
    }
    permission_witness = any(
        r.get("reason_code")
        in {
            "forbidden",
            "source_access_denied",
            "semantic_unbound",
            "permission_denied",
            "column_access_denied",
        }
        for r in completed_tool_receipts
    )
    query_call_count = sum(
        1
        for r in completed_tool_receipts
        if r.get("tool_name") in {"query_metric", "database_query"} and r.get("status") == "ok"
    )

    missing: list[str] = []
    for check in required_checks:
        if check == "metric_baseline_locked":
            if not (called_ok & {"resolve_semantics", "query_metric", "database_query"}):
                missing.append(check)
        elif check == "multidimensional_or_mix_decomposed":
            if not ("python_analysis" in called_ok or query_call_count >= 2 or permission_witness):
                missing.append(check)
        elif check == "cross_source_document_checked":
            if "search_documents" in available_tool_names and "search_documents" not in called_ok:
                missing.append(check)

    if missing:
        descriptions = [CHECK_LABELS.get(code, code) for code in missing]
        raise ActionableToolRejected(
            ActionableToolError(
                "skill_completion_incomplete",
                "switch_tool",
                "提交最终归因结论前缺少当前激活技能要求的必检分析步骤。",
                candidates=tuple(missing),
                next_action="请先补齐以下必检步骤（本轮仅提示一次）：" + "；".join(descriptions),
            )
        )
    return []


async def guard_final_answer_skill_completion(journal: Any, context: Any) -> None:
    """Check active skill completion rules in ``final_answer.complete`` before accepting."""
    if journal is None or getattr(journal, "store", None) is None:
        return
    path = execution_path.get()
    if path.startswith("root/model:"):
        path = "root"
    if path != "root":
        return

    def _inspect_and_mark() -> tuple[tuple[str, ...], list[dict[str, object]], bool]:
        with journal.store.transaction() as tx:
            _, run = journal.store.lock(tx, journal.run_id)
            journal.store.require_epoch(run, journal.epoch)
            state_key = f"skills/v1/activated/{path}"
            active_state = read_private(journal.store, tx, run.id, state_key)
            if not isinstance(active_state, dict) or not active_state.get("activated"):
                return (), [], True
            if active_state.get("completion_retried"):
                return (), [], True
            entry_state = (
                read_private(journal.store, tx, run.id, f"skills/v1/work-entry/{path}") or {}
            )
            generation = int(entry_state.get("generation") or 0)
            manifests = load_generation_manifests(tx, generation) if generation > 0 else {}
            checks: list[str] = []
            for cid in active_state.get("activated", ()):
                spec = manifests.get(cid)
                if spec:
                    for item in spec.completion_checks:
                        if item not in checks:
                            checks.append(item)
            if not checks:
                return (), [], True

            receipts: list[dict[str, object]] = []
            for obj in (run.public_view or {}).get("objects", {}).values():
                if obj.get("kind") == "execution.node":
                    val = obj.get("value") or {}
                    if val.get("kind") == "tool":
                        tool_name = (val.get("origin") or {}).get("toolName") or val.get("name")
                        status = val.get("status")
                        if status == "completed":
                            status = "ok"
                        receipts.append(
                            {
                                "tool_name": tool_name,
                                "status": status,
                                "reason_code": val.get("reasonCode"),
                            }
                        )
            return tuple(checks), receipts, False

    required_checks, receipts, skip = await asyncio.to_thread(_inspect_and_mark)
    if skip or not required_checks:
        return

    remaining_steps = getattr(getattr(context, "budget", None), "remaining_steps", 2)
    if not isinstance(remaining_steps, int):
        remaining_steps = 2

    try:
        verify_skill_completion(
            required_checks=required_checks,
            completed_tool_receipts=receipts,
            already_retried=False,
            remaining_steps=remaining_steps,
            available_tool_names=context.visible_names,
        )
    except ActionableToolRejected:

        def _mark_retried() -> None:
            with journal.store.transaction() as tx:
                _, run = journal.store.lock(tx, journal.run_id)
                journal.store.require_epoch(run, journal.epoch)
                state_key = f"skills/v1/activated/{path}"
                active_state = read_private(journal.store, tx, run.id, state_key)
                if isinstance(active_state, dict):
                    active_state = {**active_state, "completion_retried": True}
                    upsert_private(journal.store, tx, run, state_key, active_state, [])

        await asyncio.to_thread(_mark_retried)
        raise
