"""Lesson 29 unit and integration tests for progressive Skill Loader & Attribution Skill."""

from __future__ import annotations

import base64
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from compass_agent.context_runtime.profiles import ASSEMBLY
from compass_agent.execution_context import current_execution, execution_path
from compass_agent.promptops import catalog
from compass_agent.promptops.reader import PromptReader
from compass_agent.schemas import ToolSelection
from compass_agent.skills.bundle_sync import SkillBundleSyncer
from compass_agent.skills.completion import (
    guard_final_answer_skill_completion,
    verify_skill_completion,
)
from compass_agent.skills.naming import (
    normalize_skill_id,
    split_skill_id,
    validate_builtin_slug,
    validate_slash_command,
)
from compass_agent.skills.package import (
    L1_SUMMARY_TOKEN_LIMIT,
    L2_BODY_TOKEN_LIMIT,
    L3_FILE_TOKEN_LIMIT,
    build_skill_manifests,
    estimate_tokens,
)
from compass_agent.skills.runtime import (
    build_skill_assembly_trace,
    execute_load_skill_sync,
    freeze_skill_work_entry,
    resolve_eligible_skills,
)
from compass_agent.tools.artifacts import ArtifactStore
from compass_agent.tools.assembler import AssemblyInput, assemble_step
from compass_agent.tools.catalog import TOOLS
from compass_agent.tools.catalog_contracts import CatalogContext
from compass_agent.tools.contracts import (
    ExecutionReceipt,
    InProcessBinding,
    RegisteredTool,
    ToolExecutionContext,
    ToolPolicy,
)
from compass_agent.tools.errors import ActionableToolRejected
from compass_agent.tools.registry import bounded_payload, parse_arguments
from pydantic import ValidationError
from sqlalchemy.orm import Session

from .skill_eval.runner import run_evaluation
from .test_agent_run import CHAT
from .test_promptops import first_release
from .test_promptops import system as system


def _build_pool(scope_profile: str = "operations") -> dict[str, RegisteredTool]:
    ceiling = ASSEMBLY["scopeProfiles"].get(scope_profile, {}).get("toolCeiling")
    allowed: set[str] | None = None
    if ceiling:
        allowed = set(ceiling.get("base", ())) | set(ceiling.get("withSearch", ()))
        caps = set(ceiling.get("registryCapabilities", ()))
        for spec in TOOLS:
            if spec.capability in caps:
                allowed.add(spec.name)
    ctx = CatalogContext(frozenset(), database=True, sandbox=True, workflow=True)

    async def _noop(*_):
        return ExecutionReceipt("ok", "ok", "confirmed")

    return {
        spec.name: RegisteredTool(
            spec.name,
            spec.definition(ctx),
            ToolPolicy("external_write", "required")
            if spec.name == "schedule_write"
            else ToolPolicy(),
            InProcessBinding(_noop),
            parse_arguments,
            lambda *_: None,
            bounded_payload,
            governance=spec.governance,
            completion=spec.name == "final_answer",
        )
        for spec in TOOLS
        if allowed is None or spec.name in allowed
    }


class _MemoryRunStore:
    """Minimal in-memory store implementing read_private / save_private semantics for unit tests."""

    def __init__(self, engine, bundle_root: str) -> None:
        self._engine = engine
        self._private: dict[tuple[object, str], object] = {}
        self.public_views: dict[object, dict[str, object]] = {}
        self.source_settings = SimpleNamespace(compass_skills_bundle_root=bundle_root)

    def transaction(self):
        return Session(self._engine)

    def lock(self, _tx, run_id):
        return (None, SimpleNamespace(id=run_id, public_view=self.public_views.get(run_id, {})))

    def require_epoch(self, _run, _epoch) -> None:
        return None

    def private_get(self, run_id: object, key: str) -> object:
        return self._private.get((run_id, key))

    def private_put(self, run_id: object, key: str, value: object) -> None:
        self._private[(run_id, key)] = value


def test_naming_and_namespace_forward_compatibility() -> None:
    assert split_skill_id("anomaly_attribution") == ("builtin", "anomaly_attribution")
    assert normalize_skill_id("anomaly_attribution") == "builtin:anomaly_attribution"
    assert normalize_skill_id("builtin:anomaly_attribution") == "builtin:anomaly_attribution"

    for reserved_slug in (
        "builtin_sales",
        "compass_core",
        "system_diag",
        "market_demo",
        "plugin_ext",
        "tenant_custom",
        "user_macro",
        "mcp_bridge",
        "workflow_auto",
        "A_upper",
        "a",
    ):
        assert validate_builtin_slug(reserved_slug) is not None
        with pytest.raises(ActionableToolRejected) as exc_bad:
            normalize_skill_id(reserved_slug)
        assert exc_bad.value.code == "invalid_skill_identifier"

    for future_ns in ("market:fin_pack", "tenant:custom_diag", "user:my_sop"):
        with pytest.raises(ActionableToolRejected) as exc_ns:
            normalize_skill_id(future_ns)
        assert exc_ns.value.code == "skill_namespace_unsupported"

    with pytest.raises(ActionableToolRejected) as exc_unk:
        normalize_skill_id("unknown_ns:valid_slug")
    assert exc_unk.value.code == "invalid_skill_identifier"

    assert validate_slash_command("/attribution") is None
    assert validate_slash_command("/goal") is not None
    assert validate_slash_command("/sub/command") is not None
    assert validate_slash_command("attribution") is not None

    sel = ToolSelection.model_validate({"skillIds": ["anomaly_attribution"]})
    assert sel.skill_ids == ["builtin:anomaly_attribution"]
    with pytest.raises(ValidationError):
        ToolSelection.model_validate({"skillIds": ["market:external_skill"]})
    with pytest.raises(ValidationError):
        ToolSelection.model_validate({"skillIds": ["builtin_bad"]})


def test_bundled_anomaly_attribution_manifest_and_benchmark_isolation() -> None:
    skill_files = {k: v for k, v in catalog.bundled().items() if k.startswith("skills/")}
    assert "skills/anomaly_attribution/SKILL.md" in skill_files
    manifests, errors = build_skill_manifests(skill_files)
    assert errors == []
    assert "builtin:anomaly_attribution" in manifests

    spec = manifests["builtin:anomaly_attribution"]
    assert spec.name == "anomaly_attribution"
    assert spec.slash_command == "/anomaly-attribution"
    assert spec.l1_tokens <= L1_SUMMARY_TOKEN_LIMIT
    assert spec.l2_tokens <= L2_BODY_TOKEN_LIMIT
    assert len(spec.reference_files) == 4
    assert "query_metric" in spec.recommended_tools
    assert "python_analysis" in spec.recommended_tools
    for path, content in skill_files.items():
        if not path.endswith(".md"):
            continue  # Script source and data assets never enter the L3 prompt.
        if not path.endswith("SKILL.md"):
            assert estimate_tokens(content) <= L3_FILE_TOKEN_LIMIT
        assert "{{" not in content and "}}" not in content
        assert not re.search(r"\bCA-(?:0[1-9]|1[0-2])\b", content), path
        assert not re.search(
            "\u4e0d\u662f[^\n\u3002\uff1b\uff01\uff1f]{1,80}\u800c\u662f", content
        ), path


def test_package_validator_rejects_invalid_frontmatter_and_broken_links() -> None:
    bad_files = {
        "skills/demo_skill/SKILL.md": (
            "---\n"
            "name: demo_skill\n"
            f"description: {'超长摘要文本' * 40}\n"
            "---\n\n"
            "### 测试正文\n"
            "- 引用不存在文件 `references/missing_doc.md` 且包含 {{bad_var}}。\n"
        ),
        "skills/extra_meta/SKILL.md": (
            "---\n"
            "name: extra_meta\n"
            "description: 包含未声明扩展字段的技能说明。\n"
            "allowed_scopes:\n  - operations\n"
            "---\n\n"
            "### 测试正文\n"
        ),
    }
    manifests, errors = build_skill_manifests(bad_files)
    assert manifests == {}
    joined = "\n".join(errors)
    assert "双花括号" in joined
    assert "超限" in joined
    assert "missing_doc.md" in joined
    assert "extra_forbidden" in joined


def test_bundle_syncer_atomic_materialization_concurrency_and_pruning(
    system, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, engine = system
    rel1 = first_release(client)
    gen1 = int(rel1["generation"])

    with Session(engine) as tx:
        info = PromptReader.describe(tx, gen1)
        published = PromptReader.published_paths(tx, gen1)
        skill_paths = tuple(sorted(p for p in published if p.startswith("skills/")))
        loaded = PromptReader.load_exact(tx, gen1, skill_paths)

    # Pre-fetch immutable snapshot so 8 OS threads race directly on filesystem materialization
    monkeypatch.setattr(PromptReader, "describe", staticmethod(lambda _tx, _g: info))
    monkeypatch.setattr(PromptReader, "published_paths", staticmethod(lambda _tx, _g: published))
    monkeypatch.setattr(PromptReader, "load_exact", staticmethod(lambda _tx, _g, _p: loaded))

    bundle_root = tmp_path / "nas_skills"
    syncer = SkillBundleSyncer(bundle_root)

    def _worker(_idx: int) -> tuple[Path | None, str]:
        return syncer.ensure_materialized(None, gen1)  # type: ignore[arg-type]

    with ThreadPoolExecutor(max_workers=8) as pool:
        outcomes = list(pool.map(_worker, range(8)))

    paths = {p for p, _ in outcomes}
    assert len(paths) == 1
    gen_dir = next(iter(paths))
    assert gen_dir is not None and gen_dir.is_dir()
    assert gen_dir.name.startswith(f"g{gen1}_")
    assert (gen_dir / ".ready.json").is_file()
    skill_md = gen_dir / "anomaly_attribution" / "SKILL.md"
    assert skill_md.is_file()
    assert (skill_md.stat().st_mode & 0o222) == 0  # read-only mode enforced

    # Simulate two older historical generation directories and prune with keep_recent=1
    stale_old = bundle_root / "builtin" / "g0_000000000000"
    stale_pinned = bundle_root / "builtin" / "g2_ffffffffffff"
    for d in (stale_old, stale_pinned):
        d.mkdir(parents=True)
        (d / ".ready.json").write_text("{}", encoding="utf-8")

    removed = syncer.prune_stale_generations(
        keep_recent=1,
        active_generations={gen1, 2},
    )
    assert stale_old.name in removed
    assert not stale_old.exists()
    assert gen_dir.exists()
    assert stale_pinned.exists()


@pytest.mark.anyio
async def test_load_skill_l2_l3_dedup_traversal_and_finance_ceiling(
    system, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, engine = system
    gen = int(first_release(client)["generation"])
    with Session(engine) as tx:
        manifests = PromptReader.published_paths(tx, gen)
    assert any(k.startswith("skills/anomaly_attribution/") for k in manifests)

    mem_store = _MemoryRunStore(engine, str(tmp_path / "bundles"))
    monkeypatch.setattr(
        "compass_agent.skills.runtime.read_private",
        lambda store, _tx, run_id, key: store.private_get(run_id, key),
    )
    monkeypatch.setattr(
        "compass_agent.skills.runtime.save_private",
        lambda store, _tx, run, key, val, _refs: store.private_put(run.id, key, val),
    )
    monkeypatch.setattr(
        "compass_agent.skills.runtime.upsert_private",
        lambda store, _tx, run, key, val, _refs: store.private_put(run.id, key, val),
    )

    run_id = uuid4()
    run_obj = SimpleNamespace(id=run_id)
    finance_pool = _build_pool("finance")
    journal = SimpleNamespace(
        store=mem_store,
        engine=engine,
        run_id=run_id,
        epoch=1,
        run=run_obj,
        context_binding={"generation": gen, "scopeProfile": "finance"},
        tool_entries=finance_pool,
        tool_selection={},
    )

    with Session(engine) as tx:
        # SubAgent must receive zero skills
        sub_manifests, _ = build_skill_manifests(
            {k: v for k, v in catalog.bundled().items() if k.startswith("skills/")}
        )
        sub_res = resolve_eligible_skills(
            sub_manifests,
            scope_profile="operations",
            task="data_analysis",
            scene_id="SC-03",
            caller_role="subagent",
            capability_grants=frozenset({"database_read"}),
        )
        assert sub_res.eligible == {}
        assert ("builtin:anomaly_attribution", "role") in sub_res.excluded

        entry = freeze_skill_work_entry(
            journal,
            tx,
            run_obj,
            "root",
            scope_profile="finance",
            task="data_analysis",
            scene_id="SC-03",
            caller_role="root",
            capability_grants=frozenset({"database_read", "documents_read"}),
        )
        assert entry["eligible_ids"] == ["builtin:anomaly_attribution"]

        # 1. L2 activation under finance scope: unlocks allowed tools, blocks python_analysis
        payload_l2 = execute_load_skill_sync(
            journal, tx, run_obj, "root", "anomaly_attribution", None
        )
        assert payload_l2["status"] == "activated"
        assert payload_l2["skillId"] == "builtin:anomaly_attribution"
        assert "python_analysis" not in payload_l2["unlockedTools"]  # type: ignore[operator]
        assert "query_metric" in payload_l2["unlockedTools"]  # type: ignore[operator]

        # 2. Second L2 call in same run is deduplicated
        payload_l2_dup = execute_load_skill_sync(
            journal, tx, run_obj, "root", "builtin:anomaly_attribution", None
        )
        assert payload_l2_dup["status"] == "already_active"

        # 3. Valid L3 reference read + deduplication
        payload_l3 = execute_load_skill_sync(
            journal,
            tx,
            run_obj,
            "root",
            "anomaly_attribution",
            "references/gross_margin_mix_tree.md",
        )
        assert payload_l3["status"] == "loaded"
        assert "毛利" in str(payload_l3["content"])

        payload_l3_dup = execute_load_skill_sync(
            journal,
            tx,
            run_obj,
            "root",
            "anomaly_attribution",
            "references/gross_margin_mix_tree.md",
        )
        assert payload_l3_dup["status"] == "already_loaded_in_run"

        # 4. Path traversal & forbidden file extensions rejected with ActionableToolRejected
        for bad_path in (
            "../../etc/passwd",
            "SKILL.md",
            "scripts/exploit.py",
            "references/not_there.md",
        ):
            with pytest.raises(ActionableToolRejected) as exc_info:
                execute_load_skill_sync(
                    journal, tx, run_obj, "root", "anomaly_attribution", bad_path
                )
            assert exc_info.value.code == "invalid_skill_path"

        trace = build_skill_assembly_trace(journal, tx, "root")
        assert trace is not None
        assert trace["trigger_mode"] == "model_auto"
        assert trace["activated"] == ["builtin:anomaly_attribution"]
        assert trace["read_refs"] == ["anomaly_attribution:references/gross_margin_mix_tree.md"]
        assert trace["l1_tokens"] > 0 and trace["l2_tokens"] > 0 and trace["l3_tokens"] > 0


def test_mid_run_skill_activated_tools_append_at_tail_preserving_prefix_digest() -> None:
    pool = _build_pool("operations")
    step1 = assemble_step(
        pool,
        AssemblyInput(
            scope_profile="operations",
            task="business_qa",
            scene_id="SC-01",
            phase="query",
            caller_role="root",
            plugins_permitted=False,
            has_eligible_skills=True,
        ),
    )
    step1_names = [d.function.name for d in step1.definitions]
    assert "load_skill" in step1_names
    assert "python_analysis" not in step1_names

    # Mid-run load_skill unlocks python_analysis even when plugins_permitted=False
    step2 = assemble_step(
        pool,
        AssemblyInput(
            scope_profile="operations",
            task="business_qa",
            scene_id="SC-01",
            phase="query",
            caller_role="root",
            plugins_permitted=False,
            has_eligible_skills=True,
            runtime_skill_tools=("python_analysis", "query_metric"),
        ),
    )
    step2_names = [d.function.name for d in step2.definitions]
    assert "python_analysis" in step2_names
    assert step2.trace.prefix_digest == step1.trace.prefix_digest
    assert step2_names[: len(step1_names)] == step1_names
    assert step2_names[len(step1_names) :] == ["python_analysis"]
    exposed_channels = {item.name: item.channel for item in step2.trace.exposed}
    assert exposed_channels["python_analysis"] == "skill_activated"


@pytest.mark.anyio
async def test_completion_guard_retries_at_most_once_and_honors_permission_witness(
    system, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, engine = system
    gen = int(first_release(client)["generation"])
    mem_store = _MemoryRunStore(engine, str(tmp_path / "bundles"))
    monkeypatch.setattr(
        "compass_agent.skills.completion.read_private",
        lambda store, _tx, run_id, key: store.private_get(run_id, key),
    )
    monkeypatch.setattr(
        "compass_agent.skills.completion.upsert_private",
        lambda store, _tx, run, key, val, _refs: store.private_put(run.id, key, val),
    )

    # Pure function check with permission degradation witness
    missing_with_witness = verify_skill_completion(
        required_checks=(
            "metric_baseline_locked",
            "multidimensional_or_mix_decomposed",
            "cross_source_document_checked",
        ),
        completed_tool_receipts=[
            {"tool_name": "query_metric", "status": "ok"},
            {
                "tool_name": "database_query",
                "status": "rejected",
                "reason_code": "source_access_denied",
            },
            {"tool_name": "search_documents", "status": "ok"},
        ],
        already_retried=False,
        remaining_steps=3,
        available_tool_names=frozenset({"query_metric", "database_query", "search_documents"}),
    )
    assert missing_with_witness == []

    # Guard integration: first premature final_answer rejected, second passes without dead-loop
    run_id = uuid4()
    mem_store.private_put(
        run_id,
        "skills/v1/work-entry/root",
        {"generation": gen, "eligible_ids": ["builtin:anomaly_attribution"]},
    )
    mem_store.private_put(
        run_id,
        "skills/v1/activated/root",
        {
            "generation": gen,
            "activated": ["builtin:anomaly_attribution"],
            "trigger_modes": {"builtin:anomaly_attribution": "slash_manual"},
            "read_refs": {},
            "completion_retried": False,
        },
    )
    journal = SimpleNamespace(
        store=mem_store,
        engine=engine,
        run_id=run_id,
        epoch=1,
        context_binding={"generation": gen},
        completed_tool_receipts=[{"tool_name": "query_metric", "status": "ok"}],
    )
    dummy_ctx = ToolExecutionContext(
        CHAT,
        run_id,
        uuid4(),
        SimpleNamespace(remaining=30.0),  # type: ignore[arg-type]
        SimpleNamespace(remaining_steps=3),  # type: ignore[arg-type]
        frozenset({"query_metric", "python_analysis", "search_documents", "final_answer"}),
    )
    tok_exec = current_execution.set(journal)  # type: ignore[arg-type]
    tok_path = execution_path.set("root/model:step2")
    try:
        with pytest.raises(ActionableToolRejected) as exc_guard:
            await guard_final_answer_skill_completion(journal, dummy_ctx)
        assert exc_guard.value.code == "skill_completion_incomplete"

        # Second attempt passes immediately (max 1 retry invariant)
        await guard_final_answer_skill_completion(journal, dummy_ctx)
        act_after = mem_store.private_get(run_id, "skills/v1/activated/root")
        assert isinstance(act_after, dict) and act_after["completion_retried"] is True
    finally:
        execution_path.reset(tok_path)
        current_execution.reset(tok_exec)


def test_sandbox_collector_and_artifact_store_multi_format_and_symlink_rejection(
    tmp_path: Path,
) -> None:
    repo_root = Path(__file__).resolve().parents[3]
    collector_src = (repo_root / "deploy/sandbox/collector.py").read_text(encoding="utf-8")

    sandbox_out = tmp_path / "out"
    artifacts_dir = sandbox_out / "artifacts"
    artifacts_dir.mkdir(parents=True)
    (sandbox_out / "result.json").write_text(
        json.dumps({"summary": "ok", "delta": -12.4}), encoding="utf-8"
    )
    (artifacts_dir / "attribution-report.md").write_text(
        "# 华东大区毛利率异动诊断报告\n\n- 净毛利率下降 3.2pp。\n", encoding="utf-8"
    )
    (artifacts_dir / "contribution-breakdown.csv").write_text(
        "channel,delta_yuan,share_pct\nlivestream,-182000,78.5\n", encoding="utf-8"
    )
    (artifacts_dir / "attribution-summary.json").write_text(
        json.dumps({"primary_driver": "livestream", "mix_effect_pp": -2.1}),
        encoding="utf-8",
    )

    patched_code = collector_src.replace('"/workspace"', f"{str(sandbox_out)!r}")
    proc = subprocess.run(
        [sys.executable, "-c", patched_code],
        check=True,
        capture_output=True,
        text=True,
    )
    envelope = json.loads(proc.stdout)
    assert envelope["result"]["summary"] == "ok"
    collected = {item["name"]: item for item in envelope["artifacts"]}
    assert set(collected) == {
        "attribution-report.md",
        "contribution-breakdown.csv",
        "attribution-summary.json",
    }

    # Verify ArtifactStore registers all 3 named artifacts and extracts Markdown H1 title
    store = ArtifactStore()
    ctx = ToolExecutionContext(
        CHAT,
        uuid4(),
        uuid4(),
        SimpleNamespace(remaining=30.0, require_running=lambda: None),  # type: ignore[arg-type]
        SimpleNamespace(),  # type: ignore[arg-type]
        frozenset({"python_analysis"}),
        call_id="call_py_1",
    )
    for name, item in collected.items():
        raw_bytes = base64.b64decode(item["dataBase64"])
        ref = store.register_named(name, item["mediaType"], raw_bytes, ctx)
        assert len(ref.sha256) == 64
        if name == "attribution-report.md":
            assert ref.title == "华东大区毛利率异动诊断报告"

    # Symlink inside artifacts/ must be rejected without leaking symlinked secret content
    secret_target = tmp_path / "secret.txt"
    secret_target.write_text("top-secret", encoding="utf-8")
    (artifacts_dir / "leak.md").symlink_to(secret_target)
    proc_bad = subprocess.run(
        [sys.executable, "-c", patched_code],
        check=True,
        capture_output=True,
        text=True,
    )
    bad_env = json.loads(proc_bad.stdout)
    assert bad_env.get("artifactsRejected") is True
    assert bad_env.get("artifacts") == []
    assert "top-secret" not in proc_bad.stdout


def test_skill_eval_runner_three_way_comparison_passes_all_release_gates(
    tmp_path: Path,
) -> None:
    report = run_evaluation()
    assert report["case_count"] == 12
    assert report["release_gates"]["passed"] is True
    assert (report["v1_vs_v2_skill_token_reduction"] or 0.0) >= 0.40

    v0 = report["summaries"]["v0_none"]
    v1 = report["summaries"]["v1_monolithic"]
    v2 = report["summaries"]["v2_progressive"]
    assert v0["effectiveness"]["E2_trajectory_compliance"] == 0.0
    assert v1["effectiveness"]["E1_neg_false_trigger_rate"] == 1.0
    assert v2["effectiveness"]["E1_trigger_f1"] == 1.0
    assert v2["effectiveness"]["E1_neg_false_trigger_rate"] == 0.0
    assert v2["effectiveness"]["E2_trajectory_compliance"] == 1.0
    assert v2["effectiveness"]["E4_spurious_rejection_rate"] == 1.0
    assert v2["effectiveness"]["E5_artifact_integrity_rate"] == 1.0
