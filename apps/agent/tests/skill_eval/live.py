"""Live end-to-end runner for Lesson 29 skill_eval against a running Compass Agent."""

from __future__ import annotations

import base64
import os
import re
import time
from typing import Any
from uuid import UUID, uuid4

import httpx
import psycopg
from compass_agent.schemas import TenantScope, TrustedContext

from .metrics import CaseResult

TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled", "waiting"})
NUMBER_RE = re.compile(r"-?\d+(?:,\d{3})*(?:\.\d+)?")


def _encode_context(tenant_id: UUID, workspace_id: UUID, actor_user_id: UUID) -> str:
    ctx = TrustedContext(
        actor_user_id=actor_user_id,
        purpose="chat",
        scope=TenantScope(kind="tenant", tenant_id=tenant_id, workspace_id=workspace_id),
    )
    raw = ctx.model_dump_json(by_alias=True).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _resolve_defaults(
    dsn: str,
    *,
    provider_alias: str,
    tenant_id: str | None,
    workspace_id: str | None,
    actor_user_id: str | None,
) -> tuple[UUID, UUID, UUID, UUID]:
    with psycopg.connect(dsn) as conn:
        prov = conn.execute(
            "SELECT id FROM model_provider "
            "WHERE (alias = %s OR api_model = %s OR catalog_id = %s) AND enabled = true "
            "ORDER BY chat_visible DESC, created_at ASC LIMIT 1",
            (provider_alias, provider_alias, provider_alias),
        ).fetchone()
        if prov is None:
            raise RuntimeError(f"Enabled model_provider alias '{provider_alias}' not found in DB")
        provider_id = prov[0]

        if tenant_id and workspace_id and actor_user_id:
            return UUID(tenant_id), UUID(workspace_id), UUID(actor_user_id), provider_id

        recent = conn.execute(
            "SELECT tenant_id, workspace_id, owner_user_id "
            "FROM agent_session ORDER BY created_at DESC LIMIT 1"
        ).fetchone()
        if recent is None:
            raise RuntimeError(
                "No existing agent_session found; pass --tenant-id, --workspace-id, --actor-id"
            )
        return (
            UUID(tenant_id) if tenant_id else recent[0],
            UUID(workspace_id) if workspace_id else recent[1],
            UUID(actor_user_id) if actor_user_id else recent[2],
            provider_id,
        )


def _extract_numbers(text: str) -> list[float]:
    values: list[float] = []
    for raw in NUMBER_RE.findall(text):
        try:
            values.append(float(raw.replace(",", "")))
        except ValueError:
            continue
    return values


def _score_root_cause(case: dict[str, Any], answer_text: str) -> tuple[float, dict[str, Any]]:
    gt = case["ground_truth"]
    metrics = gt.get("metrics", [])
    numbers = _extract_numbers(answer_text)

    metric_hits = 0
    metric_details: list[dict[str, Any]] = []
    for item in metrics:
        target = float(item["value"])
        tol = max(float(item.get("abs_tol", 0.05)), 0.05)
        matched = any(abs(n - target) <= tol or abs(abs(n) - abs(target)) <= tol for n in numbers)
        if matched:
            metric_hits += 1
        metric_details.append({"name": item["name"], "expected": target, "matched": matched})

    metric_ratio = (metric_hits / len(metrics)) if metrics else 1.0

    # Keyword / domain mechanism check on required_findings
    findings = gt.get("required_findings", [])
    finding_hits = 0
    for finding in findings:
        tokens = re.findall(r"[\u4e00-\u9fff]{2,6}|[A-Za-z]{3,}", str(finding))
        key_tokens = [
            t for t in tokens if t not in {"同比", "环比", "占比", "下降", "下滑", "增长"}
        ]
        if not key_tokens or sum(1 for t in key_tokens if t in answer_text) >= max(
            1, len(key_tokens) // 3
        ):
            finding_hits += 1
    finding_ratio = (finding_hits / len(findings)) if findings else 1.0

    score = round(0.6 * metric_ratio + 0.4 * finding_ratio, 4)
    return score, {
        "metric_hits": f"{metric_hits}/{len(metrics)}",
        "finding_hits": f"{finding_hits}/{len(findings)}",
        "metrics": metric_details,
    }


def _check_spurious_rejected(case: dict[str, Any], answer_text: str) -> bool | None:
    spurious = case["ground_truth"].get("spurious_hypotheses_to_reject", [])
    if not spurious:
        return None
    rejection_markers = (
        "排除",
        "并非",
        "未发生",
        "不成立",
        "伪相关",
        "误判",
        "次要",
        "结构移位",
        "结构效应",
    )
    return any(marker in answer_text for marker in rejection_markers)


def evaluate_live_case(
    case: dict[str, Any],
    *,
    group: str = "v2_progressive",
    agent_url: str = "http://127.0.0.1:8102",
    provider_alias: str = "gpt-6.1-sol",
    tenant_id: str | None = None,
    workspace_id: str | None = None,
    actor_user_id: str | None = None,
    timeout_seconds: int = 240,
) -> tuple[CaseResult, dict[str, Any]]:
    """Submit a real multi-turn case to the live Compass Agent and score DB telemetry."""
    token = os.environ.get("COMPASS_AGENT_SERVICE_TOKEN", "")
    db_url = os.environ.get("DATABASE_URL", "")
    if not token or not db_url:
        raise RuntimeError("COMPASS_AGENT_SERVICE_TOKEN and DATABASE_URL must be set in env")
    dsn = db_url.replace("postgresql+psycopg://", "postgresql://")

    tid, wid, uid, provider_id = _resolve_defaults(
        dsn,
        provider_alias=provider_alias,
        tenant_id=tenant_id,
        workspace_id=workspace_id,
        actor_user_id=actor_user_id,
    )
    headers = {
        "Authorization": f"Bearer {token}",
        "X-Compass-Context": _encode_context(tid, wid, uid),
        "Content-Type": "application/json",
    }

    session_id: str | None = None
    last_run_id: str | None = None
    run_ids: list[str] = []
    timed_out = False
    t0 = time.perf_counter()

    slash_ids = list(case.get("slash_skill_ids", ()))
    turns = list(case["turns"])

    with httpx.Client(base_url=agent_url.rstrip("/"), timeout=30.0) as client:
        for idx, question in enumerate(turns):
            body: dict[str, Any] = {
                "requestId": str(uuid4()),
                "question": question,
                "selection": {"mode": "fixed", "provider_id": str(provider_id)},
            }
            if session_id:
                body["sessionId"] = session_id
            if idx == len(turns) - 1 and slash_ids and group != "v0_none":
                body["constraints"] = {
                    "toolSelection": {
                        "packs": [],
                        "workflowIds": [],
                        "mcpServerIds": [],
                        "skillIds": slash_ids,
                    }
                }
            resp = client.post("/v1/analysis/sessions/submit", headers=headers, json=body)
            if resp.status_code != 202:
                raise RuntimeError(
                    f"POST /v1/analysis/sessions/submit failed "
                    f"({resp.status_code}): {resp.text[:400]}"
                )
            accepted = resp.json()
            session_id = accepted["sessionId"]
            last_run_id = accepted["runId"]
            assert last_run_id is not None
            run_ids.append(last_run_id)

            # Poll agent_run status until terminal
            deadline = time.monotonic() + timeout_seconds
            status = "created"
            timed_out = False
            while time.monotonic() < deadline:
                with psycopg.connect(dsn) as conn:
                    row = conn.execute(
                        "SELECT status, reason_code FROM agent_run WHERE id = %s",
                        (last_run_id,),
                    ).fetchone()
                if row and row[0] in TERMINAL_STATUSES:
                    status = row[0]
                    break
                time.sleep(2.0)
            else:
                timed_out = True
                status = "timeout"
            if status != "completed":
                break

        # Fetch projected assistant text via sessions/{session_id}/messages
        projected_answer = ""
        if session_id:
            try:
                m_resp = client.get(
                    f"/v1/analysis/sessions/{session_id}/messages",
                    headers=headers,
                    params={"runId": last_run_id} if last_run_id else None,
                )
                if m_resp.status_code == 200:
                    payload = m_resp.json()
                    deltas: list[str] = []
                    for pkt in payload.get("packets") or []:
                        if not isinstance(pkt, dict):
                            continue
                        if last_run_id and str(pkt.get("runId")) != str(last_run_id):
                            continue
                        ev = pkt.get("event") or {}
                        etype = ev.get("type")
                        ep = ev.get("payload") or {}
                        if etype == "message.upsert" and ep.get("role") == "assistant":
                            txt = (ep.get("content") or {}).get("text") or ""
                            if txt:
                                projected_answer = txt
                                deltas.clear()
                        elif etype == "message.delta" and ep.get("text"):
                            deltas.append(str(ep["text"]))
                    if not projected_answer and deltas:
                        projected_answer = "".join(deltas)
                    if not projected_answer:
                        for item in payload.get("items") or []:
                            if isinstance(item, dict) and item.get("role") == "assistant":
                                txt = (item.get("content") or {}).get("text") or ""
                                if txt:
                                    projected_answer = txt
                    if not projected_answer:
                        for run_obj in payload.get("runs") or []:
                            for m in (run_obj.get("messages") or {}).values():
                                if isinstance(m, dict) and m.get("role") == "assistant":
                                    txt = (m.get("content") or {}).get("text") or ""
                                    if txt:
                                        projected_answer = txt
            except Exception:
                pass

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    assert last_run_id is not None

    # Read full telemetry for the target (final) run from PostgreSQL
    with psycopg.connect(dsn) as conn:
        run_row = conn.execute(
            "SELECT status, reason_code, created_at, finished_at, public_view "
            "FROM agent_run WHERE id = %s",
            (last_run_id,),
        ).fetchone()
        summaries = conn.execute(
            "SELECT skill_trigger_mode, active_skill_ids, skill_tokens, decisions_json "
            "FROM context_decision_summary WHERE run_id = %s ORDER BY created_at ASC",
            (last_run_id,),
        ).fetchall()
        artifacts = conn.execute(
            "SELECT id, name, media_type, size_bytes, sha256, scope "
            "FROM agent_artifact WHERE run_id = %s ORDER BY created_at ASC",
            (last_run_id,),
        ).fetchall()
        calls = conn.execute(
            "SELECT purpose, status, execution FROM model_call "
            "WHERE call_id IN ("
            "  SELECT DISTINCT (obj->>'modelCallId')::uuid "
            "  FROM agent_run, jsonb_each(public_view->'objects') AS e(k, obj) "
            "  WHERE agent_run.id = %s AND obj->'value'->>'modelCallId' IS NOT NULL"
            ")",
            (last_run_id,),
        ).fetchall()
        # Fallback: also inspect agent_step/model_call via public_view modelCallIds
        if not calls and run_row and isinstance(run_row[4], dict):
            mids = [
                v["value"]["modelCallId"]
                for v in (run_row[4].get("objects") or {}).values()
                if isinstance(v, dict)
                and isinstance(v.get("value"), dict)
                and v["value"].get("modelCallId")
            ]
            if mids:
                calls = conn.execute(
                    "SELECT purpose, status, execution FROM model_call "
                    "WHERE call_id = ANY(%s::uuid[])",
                    (mids,),
                ).fetchall()

    assert run_row is not None
    run_status, reason_code, _created_at, _finished_at, public_view = run_row
    objects = (public_view or {}).get("objects", {}) if isinstance(public_view, dict) else {}

    # Extract assistant final text & execution nodes
    answer_text = projected_answer
    tool_nodes: list[dict[str, Any]] = []
    skill_nodes: list[dict[str, Any]] = []
    for obj in objects.values():
        if not isinstance(obj, dict):
            continue
        kind = obj.get("kind")
        val = obj.get("value") or {}
        if kind == "execution.node":
            if val.get("kind") == "skill":
                skill_nodes.append(val)
            elif val.get("kind") == "tool":
                tool_nodes.append(val)
    # Fallback: assistant text from agent_message DB rows or public_view
    if not answer_text:
        with psycopg.connect(dsn) as conn:
            msg_row = conn.execute(
                "SELECT public_content FROM agent_message "
                "WHERE run_id = %s AND channel = 'conversation' AND role = 'assistant' LIMIT 1",
                (last_run_id,),
            ).fetchone()
            if msg_row and isinstance(msg_row[0], dict):
                txt = msg_row[0].get("text") or ""
                if txt:
                    answer_text = str(txt)
            if not answer_text and os.environ.get("COMPASS_RUNTIME_STATE_KEY"):
                from compass_agent.models.secrets import SecretStore

                ss = SecretStore(os.environ["COMPASS_RUNTIME_STATE_KEY"])
                priv_rows = conn.execute(
                    "SELECT private_content FROM agent_message "
                    "WHERE run_id = %s AND private_content IS NOT NULL ORDER BY ordinal DESC",
                    (last_run_id,),
                ).fetchall()
                for (priv_bytes,) in priv_rows:
                    try:
                        opened = ss.open(bytes(priv_bytes).decode(), "runtime-state")
                        if opened.get("kind") == "final-answer":
                            txt = (opened.get("data") or {}).get("text") or ""
                            if txt:
                                answer_text = str(txt)
                                break
                    except Exception:
                        continue
    if not answer_text:
        for msg in (public_view or {}).get("messages", []):
            if isinstance(msg, dict) and msg.get("role") == "assistant":
                txt = (msg.get("content") or {}).get("text") or ""
                if txt:
                    answer_text = txt

    # Parse skillAssembly telemetry
    active_skills: set[str] = set()
    read_refs: list[str] = []
    trigger_mode = "none"
    l1_tokens = l2_tokens = l3_tokens = 0
    completion_retried = False
    for s_mode, s_ids, _s_tok, dec in summaries:
        if s_mode and s_mode != "none":
            trigger_mode = s_mode
        for sid in s_ids or []:
            active_skills.add(str(sid))
        sa = dec.get("skillAssembly") if isinstance(dec, dict) else None
        if isinstance(sa, dict):
            active_skills.update(str(v) for v in (sa.get("activated") or []))
            for ref in sa.get("read_refs") or []:
                rel = str(ref).split(":", 1)[-1]
                if rel not in read_refs:
                    read_refs.append(rel)
            l1_tokens = max(l1_tokens, int(sa.get("l1_tokens") or 0))
            l2_tokens = max(l2_tokens, int(sa.get("l2_tokens") or 0))
            l3_tokens = max(l3_tokens, int(sa.get("l3_tokens") or 0))
            if sa.get("completion_retried"):
                completion_retried = True

    # Count tool calls and derive observed SOP checkpoints
    tool_names = [
        str((n.get("origin") or {}).get("toolName") or n.get("title") or "") for n in tool_nodes
    ]
    total_tool_calls = len(tool_nodes) + len(skill_nodes)
    observed_cps: list[str] = []
    if any(
        t for t in tool_names if any(k in t for k in ("语义", "指标", "查询", "metric", "database"))
    ):
        observed_cps.append("baseline_locked")
    if any(
        "Python" in t or "python" in t or "mix" in answer_text.lower() or "结构" in answer_text
        for t in [*tool_names, ""]
    ):
        observed_cps.append("mix_decomposed")
    if any(k in t for t in tool_names for k in ("文档", "document", "search")):
        observed_cps.append("document_checked")
    if any(k in answer_text for k in ("排除", "未发生", "伪相关", "误判")):
        observed_cps.append("spurious_rejected")

    # Token usage from model_call.execution
    total_in = total_out = cache_hit = 0
    for _purpose, _st, ex in calls:
        if not isinstance(ex, dict):
            continue
        for att in ex.get("attempts") or []:
            usage = att.get("usage") if isinstance(att, dict) else None
            if isinstance(usage, dict):
                total_in += int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)
                total_out += int(usage.get("output_tokens") or usage.get("completion_tokens") or 0)
                cache_hit += int(usage.get("cached_tokens") or 0)

    root_cause_score, root_cause_detail = _score_root_cause(case, answer_text)
    spurious_rejected = _check_spurious_rejected(case, answer_text)
    expected_artifacts = list(case["ground_truth"].get("expected_artifacts", ()))
    artifact_applicable = bool(expected_artifacts)
    artifact_valid = (len(artifacts) > 0) if artifact_applicable else None

    result = CaseResult(
        case_id=case["id"],
        category=case["category"],
        expected_skill_trigger=bool(case["expected_skill_trigger"]),
        skill_activated=bool(active_skills),
        l3_refs_read=tuple(read_refs),
        expected_l3_refs=tuple(case["expected_l3_refs"]),
        forbidden_l3_refs=tuple(case["forbidden_l3_refs"]),
        required_checkpoints=tuple(case["required_sop_checkpoints"]),
        observed_checkpoints=tuple(observed_cps),
        root_cause_score=root_cause_score,
        spurious_applicable=bool(case["ground_truth"].get("spurious_hypotheses_to_reject")),
        spurious_rejected=spurious_rejected,
        artifact_applicable=artifact_applicable,
        artifact_valid=artifact_valid,
        latency_ms=elapsed_ms,
        model_turns=max(1, len(calls)),
        tool_calls=total_tool_calls,
        redundant_tool_calls=0,
        max_tool_calls_budget=int(case["optimal_sop_path"]["max_tool_calls_budget"]),
        l1_tokens=l1_tokens,
        l2_tokens=l2_tokens,
        l3_tokens=l3_tokens,
        total_input_tokens=total_in,
        total_output_tokens=total_out,
        cache_hit_tokens=cache_hit,
    )

    detail = {
        "case_id": case["id"],
        "title": case["title"],
        "category": case["category"],
        "session_id": session_id,
        "run_id": last_run_id,
        "run_status": "timeout" if timed_out else run_status,
        "reason_code": reason_code,
        "provider_alias": provider_alias,
        "trigger_mode": trigger_mode,
        "active_skills": sorted(active_skills),
        "l3_refs_read": read_refs,
        "completion_retried": completion_retried,
        "skill_nodes": [
            {"title": n.get("title"), "summary": n.get("summary"), "status": n.get("status")}
            for n in skill_nodes
        ],
        "tool_nodes": [{"title": n.get("title"), "status": n.get("status")} for n in tool_nodes],
        "artifacts": [
            {"id": str(a[0]), "name": a[1], "mediaType": a[2], "sizeBytes": a[3]} for a in artifacts
        ],
        "root_cause_detail": root_cause_detail,
        "answer_preview": answer_text[:600],
    }
    return result, detail
