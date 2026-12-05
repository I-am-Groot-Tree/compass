"""Progressive L1-L3 skill runtime, eligibility gate, and observability trace."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from compass_agent.context_runtime.source_access import (
    read_private,
    save_private,
    upsert_private,
)
from compass_agent.execution_context import execution_path
from compass_agent.skills.bundle_sync import SkillBundleSyncer
from compass_agent.skills.naming import normalize_skill_id, validate_skill_subpath
from compass_agent.skills.package import SkillManifest, estimate_tokens, load_generation_manifests
from compass_agent.tools.contracts import ExecutionReceipt, ToolExecutionContext
from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected

MAX_ACTIVE_SKILLS_PER_RUN = 2


@dataclass(frozen=True, slots=True)
class SkillEligibilityResult:
    eligible: dict[str, SkillManifest]
    excluded: tuple[tuple[str, str], ...]
    slash_preloaded: tuple[str, ...]
    scene_hinted: tuple[str, ...]
    l1_catalog_markdown: str
    slash_preload_markdown: str
    l1_tokens: int


def resolve_eligible_skills(
    manifests: dict[str, SkillManifest],
    *,
    scope_profile: str,
    task: str,
    scene_id: str,
    caller_role: str,
    capability_grants: frozenset[str],
    requested_skill_ids: tuple[str, ...] = (),
) -> SkillEligibilityResult:
    """Apply hard role, scope_profile, and capability gates before computing L1/slash state."""
    if caller_role == "subagent":
        return SkillEligibilityResult(
            eligible={},
            excluded=tuple((cid, "role") for cid in sorted(manifests)),
            slash_preloaded=(),
            scene_hinted=(),
            l1_catalog_markdown="",
            slash_preload_markdown="",
            l1_tokens=0,
        )

    eligible: dict[str, SkillManifest] = {}
    excluded: list[tuple[str, str]] = []

    for canonical_id, spec in sorted(manifests.items()):
        if spec.scripts and "skill_scripts" not in capability_grants:
            excluded.append((canonical_id, "sandbox"))
            continue
        needs_db = bool(
            set(spec.recommended_tools) & {"database_query", "query_metric", "resolve_semantics"}
        )
        if needs_db and "database_read" not in capability_grants:
            excluded.append((canonical_id, "permission"))
            continue
        eligible[canonical_id] = spec

    normalized_requests: list[str] = []
    for raw in requested_skill_ids:
        token = str(raw).strip()
        if not token:
            continue
        cid = token if ":" in token else f"builtin:{token}"
        if cid in eligible and cid not in normalized_requests:
            normalized_requests.append(cid)
    slash_preloaded = tuple(normalized_requests[:MAX_ACTIVE_SKILLS_PER_RUN])
    scene_hinted: tuple[str, ...] = ()

    if not eligible:
        return SkillEligibilityResult(
            eligible={},
            excluded=tuple(excluded),
            slash_preloaded=(),
            scene_hinted=(),
            l1_catalog_markdown="",
            slash_preload_markdown="",
            l1_tokens=0,
        )

    lines = ["**可用内置场景技能（available_skills）**", ""]
    for spec in eligible.values():
        lines.append(f"- `{spec.slug}`（{spec.title}）：{spec.description}")
    l1_block = "\n".join(lines)

    preload_blocks: list[str] = []
    for cid in slash_preloaded:
        spec = eligible[cid]
        files_summary = ", ".join(str(item["path"]) for item in spec.reference_files)
        preload_blocks.append(
            f"### 已通过 `{spec.slash_command}` 显式预载内置技能：{spec.title}（`{cid}`）\n\n"
            f"{spec.body_markdown}\n\n"
            f"- 可用子文件清单（按需调用 `load_skill(skill_id='{spec.slug}', path=...)` 读取）："
            f"{files_summary}"
        )
    preload_md = "\n\n".join(preload_blocks)

    return SkillEligibilityResult(
        eligible=eligible,
        excluded=tuple(excluded),
        slash_preloaded=slash_preloaded,
        scene_hinted=scene_hinted,
        l1_catalog_markdown=l1_block,
        slash_preload_markdown=preload_md,
        l1_tokens=estimate_tokens(l1_block),
    )


def derive_capability_grants(journal: Any, grants: dict[str, Any] | None = None) -> frozenset[str]:
    """Derive skill capability grants from authorized tool entries and workspace permissions."""
    caps: set[str] = set()
    entries = getattr(journal, "tool_entries", None) or {}
    if any(name in entries for name in ("database_query", "query_metric", "resolve_semantics")):
        caps.add("database_read")
    if any(name in entries for name in ("search_documents", "read_document")):
        caps.add("documents_read")
    if "run_skill_script" in entries:
        caps.add("skill_scripts")
    if "python_analysis" in entries:
        caps.add("python_sandbox")
    if grants and grants.get("analysis") is True and not entries:
        caps.add("database_read")
    return frozenset(caps)


def freeze_skill_work_entry(
    journal: Any,
    tx: Session,
    run: Any,
    path: str,
    *,
    scope_profile: str,
    task: str,
    scene_id: str,
    caller_role: str,
    capability_grants: frozenset[str],
) -> dict[str, Any]:
    """Freeze L1 skill eligibility and `/` manual preloads once at identify -> work entry."""
    entry_key = f"skills/v1/work-entry/{path}"
    existing = read_private(journal.store, tx, journal.run_id, entry_key)
    if isinstance(existing, dict):
        return existing

    binding = getattr(journal, "context_binding", None) or {}
    generation = binding.get("generation")
    settings = getattr(journal.store, "source_settings", None) or getattr(journal, "settings", None)
    skills_enabled = bool(getattr(settings, "compass_skills_enabled", True)) if settings else True
    if not isinstance(generation, int) or not skills_enabled:
        empty_state = {
            "generation": generation if isinstance(generation, int) else 0,
            "sync_source": "prompt_db_reader",
            "eligible_ids": [],
            "excluded": [],
            "slash_preloaded": [],
            "scene_hinted": [],
            "l1_catalog_markdown": "",
            "slash_preload_markdown": "",
            "l1_tokens": 0,
            "slash_recommended_tools": [],
        }
        save_private(journal.store, tx, run, entry_key, empty_state, [])
        return empty_state

    manifests = load_generation_manifests(tx, generation)
    sync_source = "prompt_db_reader"
    if manifests:
        bundle_root = getattr(settings, "compass_skills_bundle_root", "work/runtime/skills-bundles")
        try:
            _, sync_source = SkillBundleSyncer(bundle_root).ensure_materialized(tx, generation)
        except Exception:
            sync_source = "prompt_db_reader"

    selection = getattr(journal, "tool_selection", None) or {}
    requested_ids = tuple(str(v) for v in selection.get("skillIds", ()))
    resolved = resolve_eligible_skills(
        manifests,
        scope_profile=scope_profile,
        task=task,
        scene_id=scene_id,
        caller_role=caller_role,
        capability_grants=capability_grants,
        requested_skill_ids=requested_ids,
    )

    slash_tools: list[str] = []
    for cid in resolved.slash_preloaded:
        for tool_name in resolved.eligible[cid].recommended_tools:
            if tool_name not in slash_tools:
                slash_tools.append(tool_name)

    frozen_entry = {
        "generation": generation,
        "sync_source": sync_source,
        "eligible_ids": list(resolved.eligible.keys()),
        "has_script_skills": any(s.scripts for s in resolved.eligible.values()),
        "excluded": [[k, r] for k, r in resolved.excluded],
        "slash_preloaded": list(resolved.slash_preloaded),
        "scene_hinted": list(resolved.scene_hinted),
        "l1_catalog_markdown": resolved.l1_catalog_markdown,
        "slash_preload_markdown": "\n\n".join(
            p
            for p in [
                resolved.slash_preload_markdown,
                *(
                    _learned_text(journal, tx, run, resolved.eligible[cid])
                    for cid in resolved.slash_preloaded
                ),
            ]
            if p
        ),
        "l1_tokens": resolved.l1_tokens,
        "slash_recommended_tools": slash_tools,
    }
    save_private(journal.store, tx, run, entry_key, frozen_entry, [])

    if resolved.slash_preloaded:
        act_key = f"skills/v1/activated/{path}"
        if read_private(journal.store, tx, journal.run_id, act_key) is None:
            save_private(
                journal.store,
                tx,
                run,
                act_key,
                {
                    "activated": list(resolved.slash_preloaded),
                    "trigger_modes": {cid: "slash_manual" for cid in resolved.slash_preloaded},
                    "read_refs": {},
                    "completion_retried": False,
                },
                [],
            )
    return frozen_entry


def read_skill_runtime_state(
    journal: Any, tx: Session | None, path: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Read frozen work-entry state and mutable activation state for ``path``."""
    mem_entry = (getattr(journal, "skill_entry_by_path", None) or {}).get(path, {})
    mem_act = (getattr(journal, "skill_active_by_path", None) or {}).get(path, {})
    if getattr(journal, "store", None) is not None and tx is not None:
        entry = read_private(journal.store, tx, journal.run_id, f"skills/v1/work-entry/{path}")
        act = read_private(journal.store, tx, journal.run_id, f"skills/v1/activated/{path}")
        return (
            entry if isinstance(entry, dict) else mem_entry,
            act
            if isinstance(act, dict)
            else (
                mem_act
                or {
                    "activated": [],
                    "trigger_modes": {},
                    "read_refs": {},
                    "completion_retried": False,
                }
            ),
        )
    return (
        mem_entry,
        mem_act
        or {"activated": [], "trigger_modes": {}, "read_refs": {}, "completion_retried": False},
    )


def _learned_text(journal, tx, run, spec):
    if not spec.learned_files:
        return ""
    from compass_agent.skills.script_runtime import pinned_overlay

    files = pinned_overlay(journal, tx, run, spec)
    return "\n\n".join(f"工作区规则 learned/{key}\n{v['content']}" for key, v in files.items())


def execute_load_skill_sync(
    journal: Any,
    tx: Session,
    run: Any,
    exec_path: str,
    raw_skill_id: str,
    sub_path: str | None = None,
) -> dict[str, object]:
    """Synchronous core handler for ``load_skill(skill_id, path?)`` inside a DB transaction."""
    entry_state = read_private(journal.store, tx, run.id, f"skills/v1/work-entry/{exec_path}") or {}
    eligible_ids: list[str] = list(entry_state.get("eligible_ids", ()))
    generation = int(entry_state.get("generation") or 0)
    manifests = load_generation_manifests(tx, generation) if generation > 0 else {}
    candidate_slugs = tuple(manifests[cid].slug for cid in eligible_ids if cid in manifests)[:8]

    canonical_id = normalize_skill_id(raw_skill_id, candidates=candidate_slugs)
    if canonical_id not in eligible_ids or canonical_id not in manifests:
        raise ActionableToolRejected(
            ActionableToolError(
                "skill_not_available",
                "fix_arguments",
                "目标技能不在当前租户工作区或角色的获准可见池内。",
                field="skill_id",
                candidates=candidate_slugs,
                next_action=(
                    "请从系统提示词 available_skills 中选择可用技能短名，"
                    "或直接使用常规查询工具作答。"
                ),
            )
        )

    state_key = f"skills/v1/activated/{exec_path}"
    active_state = read_private(journal.store, tx, run.id, state_key) or {
        "activated": [],
        "trigger_modes": {},
        "read_refs": {},
        "completion_retried": False,
    }
    activated: list[str] = list(active_state.get("activated", ()))
    trigger_modes: dict[str, str] = dict(active_state.get("trigger_modes", {}))
    spec = manifests[canonical_id]

    if canonical_id not in activated and len(activated) >= MAX_ACTIVE_SKILLS_PER_RUN:
        raise ActionableToolRejected(
            ActionableToolError(
                "skill_activation_limit",
                "permission_denied",
                f"单次运行最多同时激活 {MAX_ACTIVE_SKILLS_PER_RUN} 个内置技能。",
                field="skill_id",
                candidates=tuple(activated),
                next_action="请继续完成已激活技能的分析流程，避免叠加过多规程。",
            )
        )

    scene_hinted_set = set(entry_state.get("scene_hinted", ()))
    inferred_mode = "scene_hinted" if canonical_id in scene_hinted_set else "model_auto"

    # Mode 1: Omit `path` -> L2 SKILL.md activation + directory listing
    if not sub_path or not sub_path.strip():
        if canonical_id in activated:
            return {
                "status": "already_active",
                "skillId": canonical_id,
                "slug": spec.slug,
                "title": spec.title,
                "generation": generation,
                "availableFiles": list(spec.reference_files),
                "nextAction": (
                    "该技能主干规程已在当前轮次激活，请直接推进分析；"
                    "需读取分支手册时传入 path 参数。"
                ),
            }
        activated.append(canonical_id)
        trigger_modes.setdefault(canonical_id, inferred_mode)
        active_state["activated"] = activated
        active_state["trigger_modes"] = trigger_modes
        upsert_private(journal.store, tx, run, state_key, active_state, [])
        entries = getattr(journal, "tool_entries", None)
        effective_unlocked = [t for t in spec.recommended_tools if not entries or t in entries]
        return {
            "status": "activated",
            "skillId": canonical_id,
            "slug": spec.slug,
            "title": spec.title,
            "generation": generation,
            "body": (spec.body_markdown + "\n\n" + _learned_text(journal, tx, run, spec)).rstrip(),
            "availableFiles": list(spec.reference_files),
            "sandboxMountPath": f"/mnt/skills/builtin/{spec.generation_dir}/{spec.slug}",
            "unlockedTools": effective_unlocked,
            "nextAction": "按当前技能主干规程推进，需要时从 availableFiles 选择参考手册。",
        }

    # Mode 2: Provide `path` -> L3 sub-resource read with strict whitelist & run-level dedup
    normalized = sub_path.strip().lstrip("/")
    sub_err = validate_skill_subpath(normalized, allow_scripts=False)
    if sub_err is not None or normalized not in spec.files_by_relpath:
        raise ActionableToolRejected(
            ActionableToolError(
                "invalid_skill_path",
                "fix_arguments",
                "子资源路径不在当前技能包白名单内。",
                field="path",
                candidates=tuple(spec.files_by_relpath.keys())[:8],
                next_action=(
                    "请从 candidates 中选择合法的 references/*.md 或 templates/*.md 相对路径。"
                ),
            )
        )

    if canonical_id not in activated:
        activated.append(canonical_id)
        trigger_modes.setdefault(canonical_id, inferred_mode)
        active_state["activated"] = activated
        active_state["trigger_modes"] = trigger_modes

    read_map: dict[str, list[str]] = {
        k: list(v) for k, v in (active_state.get("read_refs") or {}).items()
    }
    already = list(read_map.get(canonical_id, ()))
    if normalized in already:
        return {
            "status": "already_loaded_in_run",
            "skillId": canonical_id,
            "slug": spec.slug,
            "path": normalized,
            "nextAction": (
                "该参考手册已在本轮前序步骤完整加载，请直接依据已有算式与排查树继续执行，"
                "避免重复消耗上下文。"
            ),
        }

    already.append(normalized)
    read_map[canonical_id] = already
    active_state["read_refs"] = read_map
    upsert_private(journal.store, tx, run, state_key, active_state, [])
    return {
        "status": "loaded",
        "skillId": canonical_id,
        "slug": spec.slug,
        "title": spec.title,
        "generation": generation,
        "path": normalized,
        "content": spec.files_by_relpath[normalized],
    }


async def execute_load_skill(
    journal: Any,
    parsed: Any,
    exec_ctx: ToolExecutionContext,
) -> ExecutionReceipt:
    """Async tool binding entrypoint for ``load_skill``."""
    path = execution_path.get()
    if path.startswith("root/model:"):
        path = "root"

    def _run_tx() -> dict[str, object]:
        with journal.store.transaction() as tx:
            _, run = journal.store.lock(tx, journal.run_id)
            journal.store.require_epoch(run, journal.epoch)
            return execute_load_skill_sync(journal, tx, run, path, parsed.skill_id, parsed.path)

    payload = await asyncio.to_thread(_run_tx)
    active_cache = getattr(journal, "active_skill_meta", None)
    if active_cache is None:
        active_cache = {}
        journal.active_skill_meta = active_cache
    if isinstance(payload.get("skillId"), str):
        active_cache[path] = {
            "skill_id": payload["skillId"],
            "skill_title": payload.get("title"),
            "generation": payload.get("generation"),
        }
    return ExecutionReceipt(exec_ctx.call_id, "ok", "not_started", payload=payload)


def build_skill_assembly_trace(
    journal: Any, tx: Session | None, path: str
) -> dict[str, Any] | None:
    """Build per-step ``skillAssembly`` telemetry for PreparedContext & ContextOps."""
    entry_state, active_state = read_skill_runtime_state(journal, tx, path)
    if not entry_state:
        return None
    generation = int(entry_state.get("generation") or 0)
    manifests = (
        load_generation_manifests(tx, generation) if tx is not None and generation > 0 else {}
    )
    eligible_ids: list[str] = list(entry_state.get("eligible_ids", ()))
    activated: list[str] = list(active_state.get("activated", ()))
    trigger_modes: dict[str, str] = dict(active_state.get("trigger_modes", {}))
    read_refs: dict[str, list[str]] = {
        k: list(v) for k, v in (active_state.get("read_refs") or {}).items()
    }

    l1_tokens = int(entry_state.get("l1_tokens") or 0)
    l2_tokens = sum(manifests[cid].l2_tokens for cid in activated if cid in manifests)
    l3_tokens = 0
    flat_refs: list[str] = []
    unlocked_tools: list[str] = []
    for cid in activated:
        spec = manifests.get(cid)
        if spec is None:
            continue
        for tool_name in spec.recommended_tools:
            if tool_name not in unlocked_tools:
                unlocked_tools.append(tool_name)
        ref_lookup = {str(item["path"]): int(item["tokens"]) for item in spec.reference_files}  # type: ignore[arg-type]
        for rel in read_refs.get(cid, ()):
            flat_refs.append(f"{spec.slug}:{rel}")
            l3_tokens += ref_lookup.get(rel, 0)

    primary_mode = "none"
    if activated:
        modes = [trigger_modes.get(cid, "model_auto") for cid in activated]
        for candidate in ("slash_manual", "scene_hinted", "model_auto"):
            if candidate in modes:
                primary_mode = candidate
                break

    return {
        "generation": generation,
        "sync_source": entry_state.get("sync_source", "prompt_db_reader"),
        "trigger_mode": primary_mode,
        "eligible": eligible_ids,
        "excluded": [
            {"skill_id": str(item[0]), "reason": str(item[1])}
            for item in entry_state.get("excluded", ())
            if isinstance(item, (list, tuple)) and len(item) == 2
        ],
        "activated": activated,
        "read_refs": flat_refs,
        "unlocked_tools": unlocked_tools,
        "completion_retried": bool(active_state.get("completion_retried", False)),
        "l1_tokens": l1_tokens,
        "l2_tokens": l2_tokens,
        "l3_tokens": l3_tokens,
        "total_skill_tokens": l1_tokens + l2_tokens + l3_tokens,
    }
