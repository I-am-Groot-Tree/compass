"""Paired real-provider experiment with an isolated, network-disabled production script runner."""

import argparse
import base64
import concurrent.futures
import inspect
import json
import math
import os
import re
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from compass_agent.api.skill_overlays import edit_file, list_versions, rollback_file
from compass_agent.promptops.reader import PromptReader
from compass_agent.schemas import (
    DashboardSpec,
    SkillLearnedEdit,
    SkillLearnedRollback,
    TenantScope,
    TrustedContext,
)
from compass_agent.skills.bundle_sync import SkillBundleSyncer
from compass_agent.skills.evolution import enqueue_signal, load_active_files, process_next
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from ..context_fixture import install_prompts
from ..test_database_tools_integration import db, targets
from .cases import cases
from .fixtures import saved_run

SKILL = "executive_dashboard_and_report"
BUILD = "build_dashboard_bundle.py"
VALIDATE = "validate_dashboard_and_report.py"
FILE = "dashboard_recipes.json"
IMAGE = "compass-sandbox-python:lesson18"
SOURCE_INFO = (
    "两种时间序列度量是 sales、profit，金额单位元。ratio 名为 margin。所有给定查询均已获授权。"
    "卡片字段为 card_id、type、dataset_id、metric_keys 数组，type 可选 kpi_card、trend_line、"
    "dual_axis_combo、ranking_table。日期字段 stat_date，region、warehouse 是可筛选维度。"
)
ANCHORS = (
    "正文必须各有一个可查验的 [[ref:card_id:metric_key|展示值]] 分别引用 sales、profit 和 margin。"
    "锚点 card_id 要对应包含该指标的卡片。金额两位小数，毛利率以百分比表示，保留两位小数。"
)


def headers(actor, scope, purpose):
    context = {"actor_user_id": str(actor), "scope": scope, "purpose": purpose}
    encoded = base64.urlsafe_b64encode(json.dumps(context).encode()).decode()
    return {
        "Authorization": "Bearer " + os.environ["COMPASS_AGENT_SERVICE_TOKEN"],
        "X-Compass-Context": encoded,
    }


def model(provider, request, *, max_tokens=4500):
    call_id = str(uuid4())
    with httpx.Client(base_url=os.environ["AGENT_API_URL"], timeout=180, trust_env=False) as client:
        response = client.post(
            f"/v1/models/providers/{provider}/tests",
            headers=headers(uuid4(), {"kind": "platform"}, "test"),
            json={
                "call_id": call_id,
                "input": {
                    "kind": "generate",
                    "messages": [
                        {
                            "role": "system",
                            "content": "你是经营数据分析师。遵循给定合同，一次返回 JSON 对象。",
                        },
                        {"role": "user", "content": request},
                    ],
                    "thinking": False,
                    "max_tokens": max_tokens,
                    "temperature": 0,
                },
            },
        )
        response.raise_for_status()
    answer = response.json()["text"].strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", answer, re.DOTALL)
    return json.loads(fenced[1] if fenced else answer), call_id


@contextmanager
def sandbox(workspace, bundle_root, generation):
    container = subprocess.check_output(
        [
            "docker",
            "run",
            "--rm",
            "-d",
            "--network",
            "none",
            "-v",
            f"{workspace}:/workspace",
            "-v",
            f"{bundle_root}:/mnt/skills:ro",
            IMAGE,
            "sleep",
            "3600",
        ],
        text=True,
    ).strip()
    try:

        def run(script, payload):
            ident = uuid4().hex
            directory = workspace / "executions" / ident
            directory.mkdir(mode=0o777, parents=True)
            directory.chmod(0o777)
            (directory / "input.json").write_text(json.dumps(payload, ensure_ascii=False))
            started = time.perf_counter()
            subprocess.run(
                [
                    "docker",
                    "exec",
                    container,
                    "python",
                    "-I",
                    "/opt/compass/runner.py",
                    ident,
                    "--skill",
                    SKILL,
                    "--generation",
                    generation,
                    "--script",
                    script,
                ],
                check=True,
                capture_output=True,
            )
            output = json.loads((directory / "result.json").read_text())
            return output, round((time.perf_counter() - started) * 1000)

        yield run
    finally:
        subprocess.run(["docker", "rm", "-f", container], check=True, capture_output=True)


def score(case, spec, summary, report):
    expected = case["expected"]
    try:
        DashboardSpec.model_validate(spec)
        rendered = {c["dataset_id"] for c in spec["cards"]} == set(case["sources"])
    except (ValueError, KeyError, TypeError):
        rendered = False
    atom_ok = {
        k: isinstance(summary.get(k), (float, int))
        and math.isclose(summary[k], v, rel_tol=1e-6, abs_tol=1e-6)
        for k, v in expected.items()
    }
    cards = (
        {c.get("card_id"): c.get("metric_keys", []) for c in spec.get("cards", [])}
        if rendered
        else {}
    )
    anchors = set()
    for match in re.finditer(
        r"\[\[ref:([^\]|:]+):([^\]|]+)\|(-?[\d,.]+)\s*(%)?\s*(?:元|件|单|人|个|次)?\]\]", report
    ):
        cid, k, raw, percent = match.groups()
        if k in expected and k in cards.get(cid, []):
            value = float(raw.replace(",", "")) / (100 if percent else 1)
            if abs(value - expected[k]) <= (0.000051 if percent else 0.0051):
                anchors.add(k)
    return {
        "schema": rendered,
        "values": atom_ok,
        "anchors": {k: k in anchors for k in expected},
        "first_valid": rendered and all(atom_ok.values()),
    }


def paired(case, arm, provider, runner):
    started = time.perf_counter()
    common = (
        SOURCE_INFO
        + "\n"
        + case["request"]
        + "\n输入："
        + json.dumps(case["sources"], ensure_ascii=False)
    )
    call_ids = []
    times = {}
    candidate = {}
    if arm == "text":
        answer, call = model(
            provider,
            common + "\n直接返回 spec_json、summary_json、report_markdown。"
            "spec_json 含 spec_version='1.0'、cards、filters 字段，"
            "summary_json.sales 含 sales/profit/margin "
            "三项数值，计算全部行。填写 report_markdown 时，" + ANCHORS,
        )
        call_ids.append(call)
        candidate["answer"] = answer
        spec = answer.get("spec_json", {})
        summary = answer.get("summary_json", {}).get("sales", {})
        report = answer.get("report_markdown", "")
    else:
        params, call = model(
            provider,
            common + "\n你有确定性编译器，只规划其输入参数。返回 JSON 对象含 title、"
            "category、datasets 和 cards。datasets 对象的每个数据集声明 "
            "source_query_id（同输入键名）、"
            "kind='timeseries_cube' 或 'snapshot_table'、date_column、metrics 与 dimensions 数组；"
            '比率用 ratios={"margin":["profit","sales"]}，禁止将派生率重复列入 metrics。'
            "确保三个指标均有卡片可引用。不填写计算结果或报告。",
        )
        call_ids.append(call)
        built, times["build_ms"] = runner(
            BUILD,
            {
                "params": params,
                "request_text": case["request"],
                "datasets": case["sources"],
                "as_of_date": "2026-10-31",
                "learned": {},
            },
        )
        candidate["layout"] = params
        candidate["violations"] = built.get("violations", [])
        bundle = built.get("bundle", {})
        spec = bundle.get("spec_json", {})
        summary = bundle.get("summary_json", {}).get("sales", {})
        report = ""
        if bundle:
            narrative, call = model(
                provider,
                "请针对当前看板说明经营结果。返回单字段 report_markdown。"
                + ANCHORS
                + "\n卡片："
                + json.dumps(spec["cards"], ensure_ascii=False)
                + "\n已编译数值："
                + json.dumps(summary, ensure_ascii=False),
                max_tokens=900,
            )
            call_ids.append(call)
            report = narrative.get("report_markdown", "")
            validated, times["validate_ms"] = runner(
                VALIDATE, {"bundle": bundle, "params": {"report_markdown": report}, "learned": {}}
            )
            times["warnings"] = [v["rule_code"] for v in validated["violations"]]
    return {
        "arm": arm,
        "case": case["case"],
        "model_calls": call_ids,
        "candidate": candidate,
        **score(case, spec, summary, report),
        **times,
        "elapsed_ms": round((time.perf_counter() - started) * 1000),
    }


def sequence(engine, runner):
    owner, tenant, workspace = uuid4(), uuid4(), uuid4()
    scope = dict(tenant_id=tenant, workspace_id=workspace, skill_name=SKILL)
    who = TrustedContext(
        actor_user_id=owner,
        scope=TenantScope(kind="tenant", tenant_id=tenant, workspace_id=workspace),
        purpose="plugin_learned_admin",
    )
    with Session(engine) as tx:
        original = edit_file(SKILL, SkillLearnedEdit(file_key=FILE, content="{}"), who, tx)
    feedback = {
        "channels": {"required_card_types": ["dual_axis_combo"], "required_metrics": ["margin"]}
    }

    def render(region, month, cat, who=workspace, tenant_scope=tenant):
        with Session(engine) as tx:
            learned = load_active_files(
                tx, **{**scope, "workspace_id": who, "tenant_id": tenant_scope}, file_keys=[FILE]
            )
        payload = {
            "datasets": {
                "q": {
                    "columns": ["stat_date", "region", "sales", "profit"],
                    "rows": [[f"2026-{month}-12", region, 11, 3]],
                }
            },
            "params": {
                "category": cat,
                "datasets": {
                    "daily": {"source_query_id": "q", "ratios": {"margin": ["profit", "sales"]}}
                },
            },
            "as_of_date": f"2026-{month}-12",
            "learned": {k: v["content"] for k, v in learned.items()},
        }
        if cat == "inventory":
            payload["datasets"] = {
                "q": {
                    "columns": ["warehouse", "sku", "stock"],
                    "rows": [[region, "A-12", 21], [region, "A-37", 3]],
                }
            }
            payload["params"]["datasets"] = {
                "stock": {"source_query_id": "q", "kind": "snapshot_table"}
            }
        built, _ = runner(BUILD, payload)
        cards = built["bundle"]["spec_json"]["cards"]
        violations, _ = runner(
            VALIDATE, {"params": {}, "learned": payload["learned"], "bundle": built["bundle"]}
        )
        snapshots = built["bundle"]["snapshots"]
        return {
            "card_types": [c["type"] for c in cards],
            "snapshot_rows": sum(len(s["rows"]) for s in snapshots),
            "has_combo": any(c["type"] == "dual_axis_combo" for c in cards),
            "has_margin_kpi": any(
                c["type"] == "kpi_card" and "margin" in c["metric_keys"] for c in cards
            ),
            "included_metrics": sorted({k for c in cards for k in c["metric_keys"]}),
            "warnings": [v["rule_code"] for v in violations["violations"]],
        }

    before = render("华北", "09", "channels")
    unrelated_before = render("华北", "09", "inventory")
    with Session(engine) as tx, tx.begin():
        enqueue_signal(
            tx,
            **scope,
            source_run_id=saved_run(tx, who),
            actor_user_id=owner,
            file_key=FILE,
            content=json.dumps(feedback, ensure_ascii=False),
            signal_source="user_revision",
        )
    if not process_next(engine):
        raise RuntimeError("Expected a queued revision")
    with Session(engine) as tx:
        active = next(v for v in list_versions(SKILL, who, tx).items if v.is_active)
    if active.id == original.id:
        raise RuntimeError("Revision did not create an active version")
    blind = render("华南", "11", "channels")
    unrelated_after = render("西南", "12", "inventory")
    foreign = render("华南", "11", "channels", uuid4(), uuid4())
    with Session(engine) as tx:
        rollback = rollback_file(
            SKILL,
            SkillLearnedRollback(version_id=original.id, expected_version=active.version_no),
            who,
            tx,
        )
    after_rollback = render("华南", "12", "channels")
    return {
        "round1": before,
        "round2": blind,
        "round3": unrelated_after,
        "no_recurrence": [blind["has_combo"], blind["has_margin_kpi"]],
        "unrelated_preserved": unrelated_before == unrelated_after,
        "foreign_unchanged": before == foreign,
        "rollback_restored": before == after_rollback,
        "versions": [
            original.version_no,
            active.version_no,
            rollback.version_no,
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", default=os.environ.get("COMPASS_ROUTING_FLASH_PROVIDER_ID"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeats", type=int, choices=range(1, 11), default=1)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp, pytest.MonkeyPatch.context() as isolated:
        store = Path(temp)
        store.chmod(0o755)
        package_root = store / "packages"
        work_root = store / "workspace"
        work_root.mkdir()
        work_root.chmod(0o777)
        isolated.setenv("COMPASS_SKILLS_BUNDLE_ROOT", str(package_root))
        fixture = inspect.unwrap(targets)(isolated)
        make = next(fixture)
        try:
            url, _ = make("dashboard_evaluation")
            db.migrate()
            engine = install_prompts(create_engine(url))
            try:
                with Session(engine) as tx:
                    gen = PromptReader.pin_current(tx)
                    bundle, _ = SkillBundleSyncer(package_root).ensure_materialized(tx, gen)
                with (
                    sandbox(work_root, package_root, bundle.name) as run,
                    concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool,
                ):
                    futures = [
                        pool.submit(paired, case, arm, args.provider, run)
                        for _ in range(args.repeats)
                        for case in cases()
                        for arm in ("text", "script")
                    ]
                    longitudinal = sequence(engine, run)
                    results = [f.result() for f in futures]
            finally:
                engine.dispose()
        finally:
            next(fixture, None)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(
                {
                    "generation": bundle.name,
                    "provider": args.provider,
                    "paired": results,
                    "sequence": longitudinal,
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n"
        )


if __name__ == "__main__":
    main()
