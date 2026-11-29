#!/usr/bin/env python3
"""Lesson 27 End-to-End Agent API Benchmark Runner & Offline Report Generator.

Compares Legacy (v26: lesson-26-checkpoint-20261126) vs Refactored (v27: lesson-27-checkpoint-20261128)
directly through the Agent HTTP API layer across 20 multi-domain business prompts, measuring:
  1. Pure Tool Token Usage & Official gpt-6.1-sol Cost ($2/1M input, $10/1M output)
  2. Tool Execution Failure Rate, Self-Healing Rate, and Redundant Call Rate
  3. End-to-End Latency (Total, Model, Non-Sandbox Tool, Sandbox Tool, TTFT) & Total Rounds
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import statistics
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID, uuid4

import httpx
import tiktoken
from compass_agent.models.secrets import SecretStore
from sqlalchemy import create_engine, text

HERE = Path(__file__).resolve().parent
DEFAULT_DATASET = HERE / "benchmark_prompts_20.json"
DEFAULT_SUMMARY = HERE / "results" / "benchmark_run_summary.json"
DEFAULT_REPORT = HERE / "TOOL_BENCHMARK_REPORT.md"

ENCODER = tiktoken.get_encoding("o200k_base")

PRICE_INPUT_PER_M = 2.0
PRICE_CACHED_PER_M = 0.1
PRICE_OUTPUT_PER_M = 10.0


def compact_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def count_tokens(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, str):
        raw = value
    else:
        raw = compact_json(value)
    if not raw or raw in ("[]", "{}", '""'):
        return 0
    return len(ENCODER.encode(raw))


def encode_context_header(
    actor_user_id: str, tenant_id: str, workspace_id: str, purpose: str = "chat"
) -> str:
    payload = {
        "actor_user_id": actor_user_id,
        "purpose": purpose,
        "scope": {
            "kind": "tenant",
            "tenant_id": tenant_id,
            "workspace_id": workspace_id,
        },
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def open_private_envelope(state_key: str, run_id: str, kind: str, blob: bytes | None) -> Any:
    if not blob:
        return None
    decoded = SecretStore(state_key).open(blob.decode("utf-8"), "runtime-state")
    if decoded.get("runId") != str(run_id) or decoded.get("kind") != kind:
        raise ValueError(f"Envelope mismatch for {run_id} / {kind}")
    return decoded.get("data")


def classify_tool_error(tool_name: str, code: str | None, payload_text: str) -> str:
    low_code = (code or "").lower()
    low_text = payload_text.lower()
    if low_code in {"tool_not_visible", "exclusive_tool", "permission_denied", "forbidden"}:
        return "visibility_or_exclusive"
    if tool_name == "python_analysis" or "sandbox" in low_code or "traceback" in low_text:
        return "python_sandbox_error"
    if tool_name == "database_query" or any(
        k in low_code
        for k in ("sql", "column", "database_query", "syntax", "table", "schema", "ambiguous_table")
    ):
        return "sql_rejected_or_db_error"
    if any(
        k in low_code
        for k in ("expired", "not_found", "digest", "revision", "invalid_plan", "transition")
    ):
        return "handle_or_state_error"
    if "invalid_parameter" in low_code or "validation" in low_code or "json" in low_code:
        return "schema_invalid"
    return "other_tool_error"


class TwoTurnRecoveryTracker:
    """Tracks recoverable tool errors and whether the same/suggested tool succeeded within 1..2 tool rounds."""

    def __init__(self) -> None:
        self.episodes: list[dict[str, Any]] = []

    def record_failure(self, tool_name: str, round_idx: int, suggested_tool: str | None = None) -> None:
        self.episodes.append(
            {
                "tool": tool_name,
                "suggested": suggested_tool,
                "round": round_idx,
                "recovered": False,
            }
        )

    def record_success(self, tool_name: str, round_idx: int) -> None:
        for ep in reversed(self.episodes):
            dist = round_idx - ep["round"]
            if not ep["recovered"] and 1 <= dist <= 2:
                if tool_name == ep["tool"] or (ep["suggested"] and tool_name == ep["suggested"]):
                    ep["recovered"] = True
                    break

    @property
    def recoverable_count(self) -> int:
        return len(self.episodes)

    @property
    def recovered_count(self) -> int:
        return sum(1 for ep in self.episodes if ep["recovered"])


async def stream_run_to_terminal(
    client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    run_id: str,
    t_submit: float,
    timeout_s: float = 360.0,
) -> dict[str, Any]:
    """Consume SSE /v1/analysis/runs/{run_id}/events with automatic 60s cursor reconnection."""
    cursor = "0-0"
    ttft_ms: int | None = None
    terminal_status: str | None = None
    unexpected_hitl = False
    packet_count = 0
    assistant_text = ""

    while (perf_counter() - t_submit) < timeout_s:
        try:
            async with client.stream(
                "GET",
                f"{base_url}/v1/analysis/runs/{run_id}/events",
                params={"after": cursor},
                headers=headers,
                timeout=httpx.Timeout(connect=10.0, read=75.0, write=10.0, pool=10.0),
            ) as resp:
                if resp.status_code != 200:
                    body = await resp.aread()
                    return {
                        "terminal_status": f"http_{resp.status_code}",
                        "ttft_ms": ttft_ms,
                        "unexpected_hitl": unexpected_hitl,
                        "packet_count": packet_count,
                        "assistant_text": assistant_text,
                        "http_error": body.decode("utf-8", errors="ignore")[:300],
                    }
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    data_str = line[6:].strip()
                    if not data_str:
                        continue
                    envelope = json.loads(data_str)
                    if envelope.get("cursors"):
                        cursor = envelope["cursors"][-1]["seq"]
                    for pkt in envelope.get("packets", []):
                        packet_count += 1
                        evt = pkt.get("event") if isinstance(pkt.get("event"), dict) else pkt
                        evt_type = evt.get("type") or pkt.get("kind") or pkt.get("type")
                        evt_payload = (
                            evt.get("payload")
                            if isinstance(evt.get("payload"), dict)
                            else pkt
                        )
                        # Track streamed / upserted assistant text & exact TTFT
                        if evt_type in ("message.delta", "message.upsert", "answer.delta"):
                            role = evt_payload.get("role") or (
                                evt_payload.get("message") or {}
                            ).get("role")
                            if role in (None, "assistant"):
                                content_obj = evt_payload.get("content")
                                full_text = (
                                    content_obj.get("text") or content_obj.get("markdown")
                                    if isinstance(content_obj, dict)
                                    else None
                                )
                                delta_text = evt_payload.get("delta") or evt_payload.get("text")
                                if full_text is not None:
                                    assistant_text = str(full_text)
                                elif delta_text:
                                    assistant_text += str(delta_text)
                                if ttft_ms is None and assistant_text.strip():
                                    ttft_ms = round((perf_counter() - t_submit) * 1000)

                        # Detect run status updates (compass.run v2 uses event.type == "run.upsert")
                        st: str | None = None
                        if evt_type in ("run.upsert", "run.status", "run.finished"):
                            st = evt_payload.get("status")
                        if not st:
                            run_obj = pkt.get("run") or evt_payload.get("run")
                            if isinstance(run_obj, dict):
                                st = run_obj.get("status")
                        if st == "waiting":
                            unexpected_hitl = True
                            await client.post(
                                f"{base_url}/v1/analysis/runs/{run_id}/cancel",
                                headers=headers,
                                json={},
                            )
                            terminal_status = "waiting_canceled"
                            break
                        if st == "paused":
                            await client.post(
                                f"{base_url}/v1/analysis/runs/{run_id}/cancel",
                                headers=headers,
                                json={},
                            )
                            terminal_status = "paused_stopped"
                            break
                        if st in {"completed", "failed", "canceled"}:
                            terminal_status = st
                    if terminal_status in {
                        "completed",
                        "failed",
                        "canceled",
                        "waiting_canceled",
                        "paused_stopped",
                    }:
                        break
        except httpx.ReadTimeout:
            pass

        if terminal_status in {
            "completed",
            "failed",
            "canceled",
            "waiting_canceled",
            "paused_stopped",
        }:
            break
        await asyncio.sleep(0.15)

    if terminal_status is None:
        await client.post(f"{base_url}/v1/analysis/runs/{run_id}/cancel", headers=headers, json={})
        terminal_status = "benchmark_timeout"

    return {
        "terminal_status": terminal_status,
        "ttft_ms": ttft_ms,
        "unexpected_hitl": unexpected_hitl,
        "packet_count": packet_count,
        "assistant_text": assistant_text,
    }


def extract_db_telemetry(
    db_url: str,
    state_key: str,
    run_id: str,
) -> dict[str, Any]:
    """Extract exact model requests, tool invocations, token breakdown, and failure details for one Run."""
    engine = create_engine(db_url)
    with engine.connect() as conn:
        run_row = conn.execute(
            text(
                "SELECT id, status, reason_code, config_snapshot, public_view, created_at, started_at, finished_at, active_ms "
                "FROM agent_run WHERE id = :rid"
            ),
            {"rid": UUID(run_id)},
        ).mappings().first()
        if not run_row:
            raise RuntimeError(f"Run {run_id} not found in DB")

        # Model calls & physical attempts ordered chronologically
        call_rows = list(
            conn.execute(
                text(
                    "SELECT mc.call_id, mc.provider_id, mc.requested_model, mc.status AS call_status, "
                    "mp.kind AS provider_kind, mc.duration_ms AS call_duration_ms, mc.usage AS call_usage, "
                    "mc.error_code AS call_error, mc.request_content AS base_req_blob, mc.started_at, "
                    "s.node_key, s.kind AS step_kind, s.ordinal AS step_ordinal "
                    "FROM model_call mc "
                    "JOIN model_provider mp ON mp.id = mc.provider_id "
                    "LEFT JOIN agent_attempt aa ON aa.run_id = mc.run_id AND aa.id = mc.agent_attempt_id "
                    "LEFT JOIN agent_step s ON s.run_id = aa.run_id AND s.id = aa.step_id "
                    "WHERE mc.run_id = :rid "
                    "ORDER BY mc.started_at ASC, s.ordinal ASC NULLS LAST"
                ),
                {"rid": UUID(run_id)},
            ).mappings()
        )

        attempt_rows = list(
            conn.execute(
                text(
                    "SELECT ma.id, ma.call_id, ma.number, ma.requested_model, ma.status, ma.duration_ms, "
                    "ma.usage, ma.request_content, ma.output_content, ma.error_code "
                    "FROM model_attempt ma "
                    "JOIN model_call mc ON mc.call_id = ma.call_id "
                    "WHERE mc.run_id = :rid "
                    "ORDER BY ma.created_at ASC, ma.number ASC"
                ),
                {"rid": UUID(run_id)},
            ).mappings()
        )

        # Context messages (to read exact tool receipts returned to the model!)
        ctx_msg_rows = list(
            conn.execute(
                text(
                    "SELECT ordinal, channel, role, tool_call_id, public_content, private_content "
                    "FROM agent_message WHERE run_id = :rid ORDER BY ordinal ASC"
                ),
                {"rid": UUID(run_id)},
            ).mappings()
        )

        # Artifacts generated during run
        artifact_rows = list(
            conn.execute(
                text("SELECT id, name, media_type, size_bytes FROM agent_artifact WHERE run_id = :rid"),
                {"rid": UUID(run_id)},
            ).mappings()
        )

        # ContextDecisionSummary for scene_id & toolAssembly
        ctx_summaries = list(
            conn.execute(
                text(
                    "SELECT phase, scene_id, task, tokens_after_compaction, decisions_json "
                    "FROM context_decision_summary WHERE run_id = :rid ORDER BY created_at ASC"
                ),
                {"rid": UUID(run_id)},
            ).mappings()
        )

    engine.dispose()

    attempts_by_call: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
    for att in attempt_rows:
        attempts_by_call[att["call_id"]].append(dict(att))

    def parse_tool_content(raw_text: str) -> Any:
        cleaned = re.sub(
            r"^<untrusted_context[^>]*>\s*|\s*</untrusted_context>$",
            "",
            (raw_text or "").strip(),
        ).strip()
        try:
            return json.loads(cleaned)
        except Exception:
            return {"raw": cleaned[:500]}

    # Map tool_call_id -> decrypted tool receipt payload from context messages & model requests
    tool_receipts_by_id: dict[str, Any] = {}
    assistant_text_final = ""
    for m in ctx_msg_rows:
        if m["channel"] == "conversation" and m["role"] == "assistant" and m["public_content"]:
            md = m["public_content"].get("markdown") or m["public_content"].get("text") or ""
            if md:
                assistant_text_final = md
        elif m["channel"] == "context" and m["role"] == "tool" and m["private_content"]:
            try:
                opened = open_private_envelope(state_key, run_id, "message", bytes(m["private_content"]))
            except Exception:
                opened = None
            if isinstance(opened, dict):
                tc_id = m["tool_call_id"] or opened.get("tool_call_id")
                if tc_id:
                    tool_receipts_by_id[tc_id] = parse_tool_content(opened.get("content") or "")

    # Also extract public execution.node tool timings (notably python_analysis sandbox timing!)
    pub_objects = (run_row["public_view"] or {}).get("objects") or {}
    tool_nodes = [
        obj["value"]
        for obj in pub_objects.values()
        if obj.get("kind") == "execution.node" and (obj.get("value") or {}).get("kind") == "tool"
    ]
    node_by_call_id: dict[str, dict[str, Any]] = {}
    total_tool_time_ms = 0
    sandbox_tool_time_ms = 0
    non_sandbox_tool_time_ms = 0
    for tn in tool_nodes:
        tc_id = tn.get("toolCallId")
        if tc_id:
            node_by_call_id[tc_id] = tn
        s_ms = tn.get("startedAtMs")
        e_ms = tn.get("endedAtMs")
        dur = max(0, int(e_ms - s_ms)) if (s_ms is not None and e_ms is not None) else 0
        total_tool_time_ms += dur
        t_name = (tn.get("origin") or {}).get("toolName") or ""
        if t_name == "python_analysis":
            sandbox_tool_time_ms += dur
        else:
            non_sandbox_tool_time_ms += dur

    # Token & round accumulators
    tool_decl_in_tokens = 0
    tool_decl_bytes_work_steps: list[int] = []
    exposed_tool_counts_work_steps: list[int] = []
    tool_hist_in_tokens = 0
    tool_call_out_tokens = 0
    prompt_total_in_tokens_est = 0
    provider_in_tokens = 0
    provider_out_tokens = 0
    provider_reasoning_tokens = 0
    model_time_ms = 0

    classifier_calls = 0
    classifier_sources: list[str] = []
    root_llm_rounds = 0
    subagent_llm_rounds = 0
    aux_llm_rounds = 0
    tool_batch_rounds = 0

    called_tools: list[str] = []
    tool_call_records: list[dict[str, Any]] = []
    failed_calls = 0
    empty_calls = 0
    redundant_calls = 0
    failure_categories: Counter[str] = Counter()
    seen_success_signatures: set[str] = set()
    recovery = TwoTurnRecoveryTracker()
    tool_round_index = 0

    # Pre-decrypt model requests/outputs once so all tool messages (including sub_agent) populate receipts first
    decrypted_by_att_id: dict[UUID, tuple[Any, Any]] = {}
    for call in call_rows:
        cid = call["call_id"]
        base_req = None
        if call["base_req_blob"]:
            try:
                base_req = open_private_envelope(
                    state_key, run_id, "model-request", bytes(call["base_req_blob"])
                )
            except Exception:
                base_req = None
        for att in attempts_by_call.get(cid) or []:
            req = base_req
            if att.get("request_content"):
                try:
                    req = open_private_envelope(
                        state_key, run_id, "model-attempt-request", bytes(att["request_content"])
                    )
                except Exception:
                    pass
            out = None
            if att.get("output_content"):
                try:
                    out = open_private_envelope(
                        state_key, run_id, "model-attempt-output", bytes(att["output_content"])
                    )
                except Exception:
                    out = None
            decrypted_by_att_id[att["id"]] = (req, out)
            if isinstance(req, dict):
                for msg in req.get("messages") or []:
                    if msg.get("role") == "tool" and msg.get("tool_call_id"):
                        tc_id = msg["tool_call_id"]
                        if tc_id not in tool_receipts_by_id or "raw" in (
                            tool_receipts_by_id.get(tc_id) or {}
                        ):
                            c_val = msg.get("content")
                            if isinstance(c_val, str):
                                tool_receipts_by_id[tc_id] = parse_tool_content(c_val)

    def is_placeholder_answer(txt: str) -> bool:
        s = (txt or "").strip()
        return (
            not s
            or s == "结果已保存。"
            or s.startswith("这份结果的来源当前不可读取")
        )

    fallback_model_answer = ""
    for call in call_rows:
        cid = call["call_id"]
        node_key = call["node_key"] or ""
        step_kind = call["step_kind"] or ""
        is_classifier = (
            step_kind == "classifier"
            or call["provider_kind"] == "decision"
            or "intent_" in node_key
        )
        is_subagent = "/subagent:" in node_key
        is_aux = step_kind in {"ctx_select", "ctx_compact"}

        if is_classifier:
            classifier_calls += 1
            classifier_sources.append(
                "jev" if call["provider_kind"] == "decision" or "jev" in node_key else "flash"
            )
            model_time_ms += int(call["call_duration_ms"] or 0)
            continue

        if is_aux:
            aux_llm_rounds += 1
        elif is_subagent:
            subagent_llm_rounds += 1
        else:
            root_llm_rounds += 1

        atts = attempts_by_call.get(cid) or []
        for idx, att in enumerate(atts):
            model_time_ms += int(att.get("duration_ms") or 0)
            usage = att.get("usage") or (call["call_usage"] if idx == len(atts) - 1 else {}) or {}
            provider_in_tokens += int(usage.get("input_tokens") or 0)
            provider_out_tokens += int(usage.get("output_tokens") or 0)
            provider_reasoning_tokens += int(usage.get("reasoning_tokens") or 0)

            req, out = decrypted_by_att_id.get(att["id"], (None, None))
            if not is_subagent and not is_aux and att.get("status") == "completed" and isinstance(out, dict):
                out_obj = out.get("output") or {}
                if isinstance(out_obj, dict):
                    cand_txt = out_obj.get("text") or ""
                    if isinstance(cand_txt, str) and cand_txt.strip():
                        fallback_model_answer = cand_txt
                    for tc_cand in out_obj.get("tool_calls") or []:
                        fn_c = tc_cand.get("function") or {}
                        if fn_c.get("name") == "final_answer":
                            try:
                                fa_args = json.loads(fn_c.get("arguments") or "{}")
                                md_c = fa_args.get("markdown") or fa_args.get("summary") or ""
                                if isinstance(md_c, str) and md_c.strip():
                                    fallback_model_answer = md_c
                            except Exception:
                                pass

            if isinstance(req, dict):
                tools_list = req.get("tools") or []
                msgs_list = req.get("messages") or []
                if tools_list:
                    decl_toks = count_tokens(tools_list)
                    tool_decl_in_tokens += decl_toks
                    if not is_subagent and not is_aux:
                        tool_decl_bytes_work_steps.append(len(compact_json(tools_list).encode("utf-8")))
                        exposed_tool_counts_work_steps.append(len(tools_list))
                for msg in msgs_list:
                    role = msg.get("role")
                    if role == "tool":
                        tool_hist_in_tokens += count_tokens(msg)
                    elif role == "assistant" and msg.get("tool_calls"):
                        tool_hist_in_tokens += count_tokens(msg["tool_calls"])
                prompt_total_in_tokens_est += count_tokens(
                    {"messages": msgs_list, "tools": tools_list}
                )

            out_payload = (out or {}).get("output") if isinstance(out, dict) else None
            t_calls = (out_payload or {}).get("tool_calls") or []
            if t_calls:
                tool_call_out_tokens += count_tokens(t_calls)
                if att.get("status") == "completed":
                    tool_batch_rounds += 1
                    tool_round_index += 1
                    for tc in t_calls:
                        fn = tc.get("function") or {}
                        t_name = fn.get("name") or "unknown"
                        raw_args = fn.get("arguments") or "{}"
                        tc_id = tc.get("id") or ""
                        called_tools.append(t_name)

                        parsed_args: Any = {}
                        args_json_ok = True
                        try:
                            parsed_args = json.loads(raw_args)
                        except Exception:
                            args_json_ok = False

                        receipt = tool_receipts_by_id.get(tc_id)
                        tn = node_by_call_id.get(tc_id)
                        node_status = (tn or {}).get("status")

                        # Determine failure vs empty vs success
                        is_failed = False
                        is_empty = False
                        err_code: str | None = None
                        suggested_tool: str | None = None

                        if not args_json_ok:
                            is_failed = True
                            err_code = "invalid_json_arguments"
                        elif isinstance(receipt, dict):
                            inner = (
                                receipt["result"]
                                if isinstance(receipt.get("result"), dict)
                                else receipt
                            )
                            r_status = inner.get("status") or receipt.get("status")
                            deliveries = inner.get("deliveries")
                            sub_failed = isinstance(deliveries, list) and any(
                                isinstance(d, dict) and d.get("status") in {"failed", "error"}
                                for d in deliveries
                            )
                            if (
                                r_status in {"error", "failed", "unavailable"}
                                or sub_failed
                                or (
                                    (inner.get("error") or receipt.get("error"))
                                    and r_status not in ("ok", "deferred", "unavailable_binding")
                                )
                            ):
                                is_failed = True
                                err_code = str(
                                    inner.get("code")
                                    or receipt.get("code")
                                    or inner.get("error")
                                    or receipt.get("error")
                                    or ("subagent_delivery_failed" if sub_failed else "tool_error")
                                )
                                suggested_tool = (
                                    inner.get("suggestedTool")
                                    or inner.get("suggested_tool")
                                    or receipt.get("suggestedTool")
                                    or receipt.get("suggested_tool")
                                )
                            elif r_status == "empty" or node_status == "empty":
                                is_empty = True
                        elif node_status == "failed":
                            is_failed = True
                            err_code = "node_failed"
                        elif node_status == "empty":
                            is_empty = True

                        # Note: mixed-batch deferred receipt on final_answer is not an execution crash,
                        # EXCEPT in v27 exclusive_tool / deferred_until_tools_complete requires re-calling final_answer.
                        if is_failed:
                            failed_calls += 1
                            cat = classify_tool_error(t_name, err_code, compact_json(receipt or {}))
                            failure_categories[cat] += 1
                            if err_code not in {"tool_not_visible", "permission_denied", "forbidden"}:
                                recovery.record_failure(t_name, tool_round_index, suggested_tool)
                        else:
                            if is_empty:
                                empty_calls += 1
                            recovery.record_success(t_name, tool_round_index)
                            sig = f"{t_name}:{compact_json(parsed_args)}"
                            is_mech_list_conn = (
                                t_name == "database_query"
                                and isinstance(parsed_args, dict)
                                and parsed_args.get("op") == "list_connections"
                            )
                            if sig in seen_success_signatures or is_mech_list_conn:
                                redundant_calls += 1
                            seen_success_signatures.add(sig)

                        tool_call_records.append(
                            {
                                "round": tool_round_index,
                                "subagent": is_subagent,
                                "tool": t_name,
                                "failed": is_failed,
                                "empty": is_empty,
                                "error_code": err_code,
                            }
                        )

    pure_tool_in_tokens = tool_decl_in_tokens + tool_hist_in_tokens
    pure_tool_total_tokens = pure_tool_in_tokens + tool_call_out_tokens
    pure_tool_cost_usd = (
        pure_tool_in_tokens * PRICE_INPUT_PER_M / 1_000_000
        + tool_call_out_tokens * PRICE_OUTPUT_PER_M / 1_000_000
    )
    provider_total_tokens = provider_in_tokens + provider_out_tokens
    provider_cost_usd = (
        provider_in_tokens * PRICE_INPUT_PER_M / 1_000_000
        + provider_out_tokens * PRICE_OUTPUT_PER_M / 1_000_000
    )

    if is_placeholder_answer(assistant_text_final) and fallback_model_answer:
        assistant_text_final = fallback_model_answer

    routed_scene = next(
        (s["scene_id"] for s in ctx_summaries if s["scene_id"] and s["scene_id"] != "unclassified"),
        None,
    )

    return {
        "run_id": run_id,
        "db_status": run_row["status"],
        "reason_code": run_row["reason_code"],
        "routed_scene": routed_scene,
        "classifier_calls": classifier_calls,
        "classifier_sources": classifier_sources,
        "root_llm_rounds": root_llm_rounds,
        "root_total_rounds": classifier_calls + root_llm_rounds,
        "subagent_llm_rounds": subagent_llm_rounds,
        "aux_llm_rounds": aux_llm_rounds,
        "all_model_rounds": classifier_calls + root_llm_rounds + subagent_llm_rounds + aux_llm_rounds,
        "tool_batch_rounds": tool_batch_rounds,
        "total_tool_calls": len(called_tools),
        "failed_tool_calls": failed_calls,
        "empty_tool_calls": empty_calls,
        "redundant_tool_calls": redundant_calls,
        "recoverable_errors": recovery.recoverable_count,
        "recovered_errors": recovery.recovered_count,
        "failure_categories": dict(failure_categories),
        "called_tools": called_tools,
        "tool_call_records": tool_call_records,
        "avg_work_step_exposed_tools": (
            round(statistics.mean(exposed_tool_counts_work_steps), 2)
            if exposed_tool_counts_work_steps
            else 0.0
        ),
        "avg_work_step_decl_bytes": (
            round(statistics.mean(tool_decl_bytes_work_steps), 1)
            if tool_decl_bytes_work_steps
            else 0.0
        ),
        "tokens": {
            "tool_decl_in_tokens": tool_decl_in_tokens,
            "tool_hist_in_tokens": tool_hist_in_tokens,
            "tool_call_out_tokens": tool_call_out_tokens,
            "pure_tool_in_tokens": pure_tool_in_tokens,
            "pure_tool_total_tokens": pure_tool_total_tokens,
            "prompt_total_in_tokens_est": prompt_total_in_tokens_est,
            "pure_tool_in_share": (
                round(pure_tool_in_tokens / prompt_total_in_tokens_est, 4)
                if prompt_total_in_tokens_est > 0
                else None
            ),
            "pure_tool_cost_usd": round(pure_tool_cost_usd, 6),
            "provider_in_tokens": provider_in_tokens,
            "provider_out_tokens": provider_out_tokens,
            "provider_reasoning_tokens": provider_reasoning_tokens,
            "provider_total_tokens": provider_total_tokens,
            "provider_cost_usd": round(provider_cost_usd, 6),
        },
        "timing_breakdown_ms": {
            "model_time_ms": model_time_ms,
            "total_tool_time_ms": total_tool_time_ms,
            "sandbox_tool_time_ms": sandbox_tool_time_ms,
            "non_sandbox_tool_time_ms": non_sandbox_tool_time_ms,
        },
        "artifacts": [
            {"name": a["name"], "media_type": a["media_type"], "size_bytes": int(a["size_bytes"])}
            for a in artifact_rows
        ],
        "final_answer_chars": len(assistant_text_final),
        "final_answer_preview": assistant_text_final[:600],
        "final_answer_full": assistant_text_final,
    }


def evaluate_rubric(
    case: dict[str, Any],
    turns_telemetry: list[dict[str, Any]],
    unexpected_hitl: bool,
    forbidden_global: list[str],
) -> dict[str, Any]:
    rubric = case["rubric"]
    last = turns_telemetry[-1]
    all_called = [t for tr in turns_telemetry for t in tr["called_tools"]]
    all_artifacts = [a for tr in turns_telemetry for a in tr["artifacts"]]
    answer_text = last["final_answer_full"]

    all_completed = all(tr["db_status"] == "completed" for tr in turns_telemetry) and not unexpected_hitl
    nonempty = bool(answer_text.strip())

    # Check if model bailed out into asking user a clarification question without calling any work tools
    work_tools = [t for t in all_called if t != "final_answer"]
    asked_clarify_without_work = (not work_tools) and any(
        w in answer_text for w in ("请问您", "请确认", "请补充", "请指定", "需要您提供")
    )

    expect_any = rubric.get("expect_any_tools") or []
    any_ok = (not expect_any) or any(t in all_called for t in expect_any)

    expect_all = rubric.get("expect_all_tools") or []
    all_ok = all(t in all_called for t in expect_all)

    disallow = set(rubric.get("disallow_tools") or []) | set(forbidden_global)
    forbidden_hit = sorted(disallow.intersection(all_called))

    req_media = rubric.get("require_artifact_media_type")
    artifact_ok = (not req_media) or any(a["media_type"] == req_media for a in all_artifacts)

    terms = rubric.get("must_contain_any_terms") or []
    norm_answer = answer_text.replace("\\_", "_").lower()
    terms_ok = (not terms) or any(term.lower() in norm_answer for term in terms)

    passed = (
        all_completed
        and nonempty
        and not asked_clarify_without_work
        and any_ok
        and all_ok
        and not forbidden_hit
        and artifact_ok
        and terms_ok
    )
    return {
        "passed": passed,
        "all_completed": all_completed,
        "nonempty": nonempty,
        "asked_clarify_without_work": asked_clarify_without_work,
        "expect_any_ok": any_ok,
        "expect_all_ok": all_ok,
        "forbidden_hit": forbidden_hit,
        "artifact_ok": artifact_ok,
        "terms_ok": terms_ok,
    }


async def run_prompt_case(
    version_key: str,
    base_url: str,
    db_url: str,
    service_token: str,
    state_key: str,
    dataset: dict[str, Any],
    case: dict[str, Any],
) -> dict[str, Any]:
    defaults = dataset["execution_defaults"]
    ws_info = defaults["workspaces"][case["workspace"]]
    chat_headers = {
        "Authorization": f"Bearer {service_token}",
        "X-Compass-Context": encode_context_header(
            defaults["actor_user_id"], defaults["tenant_id"], ws_info["workspace_id"], "chat"
        ),
    }

    session_id: str | None = None
    turns_out: list[dict[str, Any]] = []
    e2e_total_ms = 0
    ttft_first_ms: int | None = None
    any_hitl = False

    async with httpx.AsyncClient() as client:
        for t_idx, prompt_text in enumerate(case["turns"], start=1):
            t0 = perf_counter()
            submit_body = {
                "requestId": str(uuid4()),
                "sessionId": session_id,
                "question": prompt_text,
                "selection": {
                    "mode": defaults["selection_mode"],
                    "provider_id": defaults["provider_id"],
                },
            }
            resp = await client.post(
                f"{base_url}/v1/analysis/sessions/submit",
                headers=chat_headers,
                json=submit_body,
                timeout=20.0,
            )
            if resp.status_code != 202:
                raise RuntimeError(
                    f"[{version_key} {case['id']} T{t_idx}] submit HTTP {resp.status_code}: {resp.text[:300]}"
                )
            accepted = resp.json()
            session_id = accepted["sessionId"]
            run_id = accepted["runId"]

            stream_info = await stream_run_to_terminal(client, base_url, chat_headers, run_id, t0)
            turn_e2e_ms = round((perf_counter() - t0) * 1000)
            e2e_total_ms += turn_e2e_ms
            if t_idx == 1:
                ttft_first_ms = stream_info["ttft_ms"]
            any_hitl = any_hitl or stream_info["unexpected_hitl"]

            # Allow async ContextOps recorder queue (<100ms) to flush
            await asyncio.sleep(0.25)
            telemetry = extract_db_telemetry(db_url, state_key, run_id)
            s_txt = (stream_info.get("assistant_text") or "").strip()
            if (
                s_txt
                and s_txt != "结果已保存。"
                and not s_txt.startswith("这份结果的来源当前不可读取")
            ):
                telemetry["final_answer_full"] = s_txt
                telemetry["final_answer_chars"] = len(s_txt)
                telemetry["final_answer_preview"] = s_txt[:600]
            telemetry["turn_index"] = t_idx
            telemetry["e2e_duration_ms"] = turn_e2e_ms
            telemetry["ttft_ms"] = stream_info["ttft_ms"]
            telemetry["stream_terminal_status"] = stream_info["terminal_status"]
            telemetry["unexpected_hitl"] = stream_info["unexpected_hitl"]
            turns_out.append(telemetry)

    rubric_eval = evaluate_rubric(
        case, turns_out, any_hitl, defaults["forbidden_hitl_or_goal_tools"]
    )

    # Aggregate across turns (1 turn for BM-01..19, 2 turns for BM-20)
    def sum_field(fn) -> int:
        return sum(int(fn(tr)) for tr in turns_out)

    tok_decl = sum_field(lambda t: t["tokens"]["tool_decl_in_tokens"])
    tok_hist = sum_field(lambda t: t["tokens"]["tool_hist_in_tokens"])
    tok_out = sum_field(lambda t: t["tokens"]["tool_call_out_tokens"])
    tok_pure_in = tok_decl + tok_hist
    tok_pure_total = tok_pure_in + tok_out
    tok_prompt_est = sum_field(lambda t: t["tokens"]["prompt_total_in_tokens_est"])
    prov_in = sum_field(lambda t: t["tokens"]["provider_in_tokens"])
    prov_out = sum_field(lambda t: t["tokens"]["provider_out_tokens"])
    prov_reas = sum_field(lambda t: t["tokens"]["provider_reasoning_tokens"])
    prov_total = prov_in + prov_out

    model_ms = sum_field(lambda t: t["timing_breakdown_ms"]["model_time_ms"])
    sandbox_ms = sum_field(lambda t: t["timing_breakdown_ms"]["sandbox_tool_time_ms"])
    nonsb_tool_ms = sum_field(lambda t: t["timing_breakdown_ms"]["non_sandbox_tool_time_ms"])

    merged_fail_cats: Counter[str] = Counter()
    for tr in turns_out:
        merged_fail_cats.update(tr["failure_categories"])

    # Drop full answer from public summary item (keep 600-char preview to bound JSON size)
    sanitized_turns = []
    for tr in turns_out:
        cp = {k: v for k, v in tr.items() if k != "final_answer_full"}
        sanitized_turns.append(cp)

    return {
        "case_id": case["id"],
        "domain": case["domain"],
        "domain_label": case["domain_label"],
        "workspace": case["workspace"],
        "complexity": case["complexity"],
        "version": version_key,
        "completed": rubric_eval["passed"],
        "db_terminal_ok": all(tr["db_status"] == "completed" for tr in turns_out),
        "unexpected_hitl_or_clarify": any_hitl or rubric_eval["asked_clarify_without_work"],
        "routed_scenes": [tr["routed_scene"] for tr in turns_out],
        "classifier_sources": [s for tr in turns_out for s in tr["classifier_sources"]],
        "e2e_duration_ms": e2e_total_ms,
        "e2e_ex_sandbox_ms": max(0, e2e_total_ms - sandbox_ms),
        "ttft_ms": ttft_first_ms,
        "model_time_ms": model_ms,
        "non_sandbox_tool_time_ms": nonsb_tool_ms,
        "sandbox_tool_time_ms": sandbox_ms,
        "root_llm_rounds": sum_field(lambda t: t["root_llm_rounds"]),
        "root_total_rounds": sum_field(lambda t: t["root_total_rounds"]),
        "subagent_llm_rounds": sum_field(lambda t: t["subagent_llm_rounds"]),
        "all_model_rounds": sum_field(lambda t: t["all_model_rounds"]),
        "tool_batch_rounds": sum_field(lambda t: t["tool_batch_rounds"]),
        "total_tool_calls": sum_field(lambda t: t["total_tool_calls"]),
        "failed_tool_calls": sum_field(lambda t: t["failed_tool_calls"]),
        "empty_tool_calls": sum_field(lambda t: t["empty_tool_calls"]),
        "redundant_tool_calls": sum_field(lambda t: t["redundant_tool_calls"]),
        "recoverable_errors": sum_field(lambda t: t["recoverable_errors"]),
        "recovered_errors": sum_field(lambda t: t["recovered_errors"]),
        "failure_categories": dict(merged_fail_cats),
        "called_tools": [t for tr in turns_out for t in tr["called_tools"]],
        "avg_work_step_exposed_tools": turns_out[0]["avg_work_step_exposed_tools"],
        "avg_work_step_decl_bytes": turns_out[0]["avg_work_step_decl_bytes"],
        "tokens": {
            "tool_decl_in_tokens": tok_decl,
            "tool_hist_in_tokens": tok_hist,
            "tool_call_out_tokens": tok_out,
            "pure_tool_in_tokens": tok_pure_in,
            "pure_tool_total_tokens": tok_pure_total,
            "prompt_total_in_tokens_est": tok_prompt_est,
            "pure_tool_in_share": (
                round(tok_pure_in / tok_prompt_est, 4) if tok_prompt_est > 0 else None
            ),
            "pure_tool_cost_usd": round(
                tok_pure_in * PRICE_INPUT_PER_M / 1_000_000
                + tok_out * PRICE_OUTPUT_PER_M / 1_000_000,
                6,
            ),
            "provider_in_tokens": prov_in,
            "provider_out_tokens": prov_out,
            "provider_reasoning_tokens": prov_reas,
            "provider_total_tokens": prov_total,
            "provider_cost_usd": round(
                prov_in * PRICE_INPUT_PER_M / 1_000_000
                + prov_out * PRICE_OUTPUT_PER_M / 1_000_000,
                6,
            ),
        },
        "rubric": rubric_eval,
        "turns": sanitized_turns,
    }


def pct(values: list[float | int], q: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = (len(s) - 1) * q
    lo = int(idx)
    hi = min(lo + 1, len(s) - 1)
    return round(s[lo] + (s[hi] - s[lo]) * (idx - lo), 1)


def aggregate_version(rows: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(rows)
    total_calls = sum(r["total_tool_calls"] for r in rows)
    failed_calls = sum(r["failed_tool_calls"] for r in rows)
    redundant_calls = sum(r["redundant_tool_calls"] for r in rows)
    rec_err = sum(r["recoverable_errors"] for r in rows)
    rec_ok = sum(r["recovered_errors"] for r in rows)

    decl_in = sum(r["tokens"]["tool_decl_in_tokens"] for r in rows)
    hist_in = sum(r["tokens"]["tool_hist_in_tokens"] for r in rows)
    call_out = sum(r["tokens"]["tool_call_out_tokens"] for r in rows)
    pure_in = decl_in + hist_in
    pure_total = pure_in + call_out
    prompt_est = sum(r["tokens"]["prompt_total_in_tokens_est"] for r in rows)
    pure_cost = sum(r["tokens"]["pure_tool_cost_usd"] for r in rows)

    prov_in = sum(r["tokens"]["provider_in_tokens"] for r in rows)
    prov_out = sum(r["tokens"]["provider_out_tokens"] for r in rows)
    prov_total = prov_in + prov_out
    prov_cost = sum(r["tokens"]["provider_cost_usd"] for r in rows)

    e2e_list = [r["e2e_duration_ms"] for r in rows]
    e2e_nosb_list = [r["e2e_ex_sandbox_ms"] for r in rows]
    ttft_list = [r["ttft_ms"] for r in rows if r["ttft_ms"] is not None]
    root_llm_list = [r["root_llm_rounds"] for r in rows]
    root_tot_list = [r["root_total_rounds"] for r in rows]
    all_mod_list = [r["all_model_rounds"] for r in rows]
    batch_list = [r["tool_batch_rounds"] for r in rows]

    fail_cats: Counter[str] = Counter()
    for r in rows:
        fail_cats.update(r["failure_categories"])

    return {
        "case_count": n,
        "tokens": {
            "pure_tool_total_tokens": pure_total,
            "avg_pure_tool_tokens_per_case": round(pure_total / n, 1) if n else 0,
            "p50_pure_tool_tokens_per_case": pct(
                [r["tokens"]["pure_tool_total_tokens"] for r in rows], 0.5
            ),
            "tool_decl_in_tokens": decl_in,
            "tool_hist_in_tokens": hist_in,
            "tool_call_out_tokens": call_out,
            "pure_tool_in_share": round(pure_in / prompt_est, 4) if prompt_est else None,
            "pure_tool_cost_usd": round(pure_cost, 4),
            "provider_in_tokens": prov_in,
            "provider_out_tokens": prov_out,
            "provider_total_tokens": prov_total,
            "provider_cost_usd": round(prov_cost, 4),
            "avg_exposed_tools_work_step": round(
                statistics.mean(r["avg_work_step_exposed_tools"] for r in rows), 2
            ),
            "avg_decl_bytes_work_step": round(
                statistics.mean(r["avg_work_step_decl_bytes"] for r in rows), 1
            ),
        },
        "failures": {
            "total_tool_calls": total_calls,
            "failed_tool_calls": failed_calls,
            "tool_call_failure_rate": round(failed_calls / total_calls, 4) if total_calls else 0.0,
            "cases_with_tool_error": sum(1 for r in rows if r["failed_tool_calls"] > 0),
            "prompt_tool_error_rate": round(
                sum(1 for r in rows if r["failed_tool_calls"] > 0) / n, 4
            )
            if n
            else 0.0,
            "recoverable_errors": rec_err,
            "recovered_errors": rec_ok,
            "error_recovery_rate_2turns": round(rec_ok / rec_err, 4) if rec_err else None,
            "redundant_tool_calls": redundant_calls,
            "redundant_call_rate": round(redundant_calls / total_calls, 4) if total_calls else 0.0,
            "failure_categories": dict(fail_cats),
        },
        "latency_and_rounds": {
            "sum_e2e_duration_ms": sum(e2e_list),
            "avg_e2e_duration_ms": round(statistics.mean(e2e_list), 1) if e2e_list else 0.0,
            "p50_e2e_duration_ms": pct(e2e_list, 0.5),
            "p90_e2e_duration_ms": pct(e2e_list, 0.9),
            "avg_e2e_ex_sandbox_ms": round(statistics.mean(e2e_nosb_list), 1)
            if e2e_nosb_list
            else 0.0,
            "avg_model_time_ms": round(statistics.mean(r["model_time_ms"] for r in rows), 1),
            "avg_non_sandbox_tool_time_ms": round(
                statistics.mean(r["non_sandbox_tool_time_ms"] for r in rows), 1
            ),
            "avg_sandbox_tool_time_ms": round(
                statistics.mean(r["sandbox_tool_time_ms"] for r in rows), 1
            ),
            "avg_ttft_ms": round(statistics.mean(ttft_list), 1) if ttft_list else None,
            "p50_ttft_ms": pct(ttft_list, 0.5) if ttft_list else None,
            "sum_root_llm_rounds": sum(root_llm_list),
            "avg_root_llm_rounds": round(statistics.mean(root_llm_list), 2),
            "sum_root_total_rounds": sum(root_tot_list),
            "avg_root_total_rounds": round(statistics.mean(root_tot_list), 2),
            "p50_root_total_rounds": pct(root_tot_list, 0.5),
            "p90_root_total_rounds": pct(root_tot_list, 0.9),
            "sum_all_model_rounds": sum(all_mod_list),
            "avg_all_model_rounds": round(statistics.mean(all_mod_list), 2),
            "sum_tool_batch_rounds": sum(batch_list),
            "avg_tool_batch_rounds": round(statistics.mean(batch_list), 2),
            "avg_tool_calls_per_case": round(total_calls / n, 2) if n else 0.0,
        },
        "guardrails": {
            "completed_cases": sum(1 for r in rows if r["completed"]),
            "task_completion_rate": round(sum(1 for r in rows if r["completed"]) / n, 4)
            if n
            else 0.0,
            "db_terminal_completed_cases": sum(1 for r in rows if r["db_terminal_ok"]),
            "unexpected_hitl_cases": sum(1 for r in rows if r["unexpected_hitl_or_clarify"]),
            "unexpected_hitl_rate": round(
                sum(1 for r in rows if r["unexpected_hitl_or_clarify"]) / n, 4
            )
            if n
            else 0.0,
        },
    }


def fmt_delta(old_val: float | None, new_val: float | None, is_pct_point: bool = False) -> tuple[str, str]:
    if old_val is None or new_val is None:
        return "—", "—"
    diff = new_val - old_val
    if is_pct_point:
        sign = "+" if diff > 0 else ""
        rel = f"{(diff / old_val) * 100:+.1f}%" if old_val != 0 else "—"
        return f"{sign}{diff * 100:.2f} pp", rel
    sign = "+" if diff > 0 else ""
    rel = f"{(diff / old_val) * 100:+.1f}%" if old_val != 0 else "—"
    if isinstance(old_val, int) and isinstance(new_val, int):
        return f"{sign}{diff:,}", rel
    return f"{sign}{diff:,.2f}", rel


def render_markdown_report(summary: dict[str, Any]) -> str:
    v26 = summary["aggregates"]["v26"]
    v27 = summary["aggregates"]["v27"]
    t26, t27 = v26["tokens"], v27["tokens"]
    f26, f27 = v26["failures"], v27["failures"]
    l26, l27 = v26["latency_and_rounds"], v27["latency_and_rounds"]
    g26, g27 = v26["guardrails"], v27["guardrails"]

    def row_int(dim: str, label: str, a: int, b: int) -> str:
        d, r = fmt_delta(a, b)
        return f"| {dim} | {label} | `{a:,}` | `{b:,}` | `{d}` | **{r}** |"

    def row_flt(dim: str, label: str, a: float | None, b: float | None, unit: str = "", digits: int = 1) -> str:
        sa = f"`{a:,.{digits}f}{unit}`" if a is not None else "—"
        sb = f"`{b:,.{digits}f}{unit}`" if b is not None else "—"
        d, r = fmt_delta(a, b)
        return f"| {dim} | {label} | {sa} | {sb} | `{d}{unit}` | **{r}** |"

    def row_rate(dim: str, label: str, a: float | None, b: float | None, num_den_a: str = "", num_den_b: str = "") -> str:
        sa = f"`{a * 100:.2f}%` {num_den_a}".strip() if a is not None else f"— {num_den_a}".strip()
        sb = f"`{b * 100:.2f}%` {num_den_b}".strip() if b is not None else f"— {num_den_b}".strip()
        d, r = fmt_delta(a, b, is_pct_point=True)
        return f"| {dim} | {label} | {sa} | {sb} | `{d}` | **{r}** |"

    lines = [
        "# 第 27 课｜新旧版本工具体系 20 题端到端对比评测报告（Agent API 直连）",
        "",
        f"> 生成时间：`{summary['generated_at']}` · 主执行模型：`gpt-6.1-sol`（全局固定） · 意图路由：`jev_with_flash`（JEV 优先，异常降级 Flash）",
        "> 关联方案：[TOOL_BENCHMARK_PLAN.md](./TOOL_BENCHMARK_PLAN.md) · 评测题集：[benchmark_prompts_20.json](./benchmark_prompts_20.json) · 原始指标归档：[results/benchmark_run_summary.json](./results/benchmark_run_summary.json)",
        "",
        "## 1. 执行摘要与对照基线",
        "",
        "- **旧版基线（`v26-legacy`）**：Git 标签 `lesson-26-checkpoint-20261126` (`5180841`)，Agent 数据库迁移版本 `0020`，`answerProtocol=2`（19 个静态复合工具全量平铺暴露 `42.7 KB`、含机械参数与 `$defs`、黑盒错误码、全文 JSON `final_answer` 及 `candidateDigest`/`evidenceRevision` 多轮校验）。",
        "- **新版实验组（`v27-refactored`）**：Git 标签 `lesson-27-checkpoint-20261128` (`f31263e`) 并同步工作区最新修订的全套工具 `description` 与 `model_schema.py` 声明，Agent 数据库迁移版本 `0021`，`answerProtocol=3`（单一通用原语扁平 Schema、机械参数代码下沉、三通道确定性动态组装、`ActionableToolError` + `SAVEPOINT` 错列候选提示、独立无工具流式收口）。",
        "- **执行与计价口径**：直连独立隔离的 Agent HTTP 接口层（`18102` vs `28102`），跑满 **20 道跨 7 大业务域真实分析题（共 40 次会话，单题限时 360s）**；主执行模型全局固定为 `gpt-6.1-sol`（官方单价：输入 \\$2.00 / 百万 Token、输出 \\$10.00 / 百万 Token，分词器 `o200k_base`），意图分流采用 `jev_with_flash`（100% 默认先走 `jev-latest`，不确定时降级 `gpt-6.1-sol`）。",
        "",
        "## 2. 三大核心维度全景对比总表",
        "",
        "| 维度 | 指标项 | 旧版 (`v26-legacy`) | 新版 (`v27-refactored`) | 绝对变化 (`Δ`) | 相对变化 (`%`) |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
        row_int("**1. 纯工具 Token**", "**20 题纯工具总 Token (`pure_tool_total_tokens`)**", t26["pure_tool_total_tokens"], t27["pure_tool_total_tokens"]),
        row_flt("", "单题平均纯工具 Token", t26["avg_pure_tool_tokens_per_case"], t27["avg_pure_tool_tokens_per_case"], "", 1),
        row_int("", "├ 工具声明输入 Token (`tool_decl_in_tokens`)", t26["tool_decl_in_tokens"], t27["tool_decl_in_tokens"]),
        row_int("", "├ 工具历史回执输入 Token (`tool_hist_in_tokens`)", t26["tool_hist_in_tokens"], t27["tool_hist_in_tokens"]),
        row_int("", "└ 工具调用参数输出 Token (`tool_call_out_tokens`)", t26["tool_call_out_tokens"], t27["tool_call_out_tokens"]),
        row_rate("", "纯工具输入占总 Prompt 比例 (`pure_tool_in_share`)", t26["pure_tool_in_share"], t27["pure_tool_in_share"]),
        row_flt("", "工作步单轮平均挂载工具数", t26["avg_exposed_tools_work_step"], t27["avg_exposed_tools_work_step"], " 项", 1),
        row_flt("", "工作步单轮平均工具声明字节", t26["avg_decl_bytes_work_step"], t27["avg_decl_bytes_work_step"], " B", 1),
        row_flt("", "**纯工具官方计价成本 (`pure_tool_cost_usd`)**", t26["pure_tool_cost_usd"], t27["pure_tool_cost_usd"], " USD", 4),
        row_int("", "Provider 实报账单总 Token（含正文与提示词对照）", t26["provider_total_tokens"], t27["provider_total_tokens"]),
        row_flt("", "Provider 实报账单总成本（USD 对照）", t26["provider_cost_usd"], t27["provider_cost_usd"], " USD", 4),
        row_rate(
            "**2. 工具失败率**",
            "**工具调用总失败率 (`tool_call_failure_rate`)**",
            f26["tool_call_failure_rate"],
            f27["tool_call_failure_rate"],
            f"({f26['failed_tool_calls']}/{f26['total_tool_calls']})",
            f"({f27['failed_tool_calls']}/{f27['total_tool_calls']})",
        ),
        row_rate(
            "",
            "题目级工具踩雷率 (`prompt_tool_error_rate`)",
            f26["prompt_tool_error_rate"],
            f27["prompt_tool_error_rate"],
            f"({f26['cases_with_tool_error']}/{v26['case_count']})",
            f"({f27['cases_with_tool_error']}/{v27['case_count']})",
        ),
        row_rate(
            "",
            "两轮内错误自愈率 (`error_recovery_rate_2turns`)",
            f26["error_recovery_rate_2turns"],
            f27["error_recovery_rate_2turns"],
            f"({f26['recovered_errors']}/{f26['recoverable_errors']})",
            f"({f27['recovered_errors']}/{f27['recoverable_errors']})",
        ),
        row_rate(
            "",
            "冗余与机械废调用率 (`redundant_call_rate`)",
            f26["redundant_call_rate"],
            f27["redundant_call_rate"],
            f"({f26['redundant_tool_calls']}/{f26['total_tool_calls']})",
            f"({f27['redundant_tool_calls']}/{f27['total_tool_calls']})",
        ),
        row_flt("**3. 总耗时与轮数**", "**单题平均端到端总耗时 (`avg_e2e_duration_ms`)**", l26["avg_e2e_duration_ms"] / 1000, l27["avg_e2e_duration_ms"] / 1000, " s", 2),
        row_flt("", "单题 P50 端到端耗时", l26["p50_e2e_duration_ms"] / 1000, l27["p50_e2e_duration_ms"] / 1000, " s", 2),
        row_flt("", "单题 P90 端到端耗时", l26["p90_e2e_duration_ms"] / 1000, l27["p90_e2e_duration_ms"] / 1000, " s", 2),
        row_flt("", "剔除 Python 沙箱耗时后的单题均时", l26["avg_e2e_ex_sandbox_ms"] / 1000, l27["avg_e2e_ex_sandbox_ms"] / 1000, " s", 2),
        row_flt("", "首字响应时间均值 (`avg_ttft_ms`)", (l26["avg_ttft_ms"] or 0) / 1000 if l26["avg_ttft_ms"] else None, (l27["avg_ttft_ms"] or 0) / 1000 if l27["avg_ttft_ms"] else None, " s", 2),
        row_flt("", "**主链路平均模型总轮数 (`avg_root_total_rounds`)**", l26["avg_root_total_rounds"], l27["avg_root_total_rounds"], " 轮", 2),
        row_flt("", "主链路平均推理轮数（不含意图识别）", l26["avg_root_llm_rounds"], l27["avg_root_llm_rounds"], " 轮", 2),
        row_flt("", "全链路平均物理模型总轮数（含子 Agent）", l26["avg_all_model_rounds"], l27["avg_all_model_rounds"], " 轮", 2),
        row_flt("", "平均工具交互批次轮数 (`avg_tool_batch_rounds`)", l26["avg_tool_batch_rounds"], l27["avg_tool_batch_rounds"], " 轮", 2),
        row_flt("", "单题平均工具调用总次数 (`avg_tool_calls_per_case`)", l26["avg_tool_calls_per_case"], l27["avg_tool_calls_per_case"], " 次", 2),
        row_rate(
            "**护栏指标**",
            "任务有效完成率 (`task_completion_rate`)",
            g26["task_completion_rate"],
            g27["task_completion_rate"],
            f"({g26['completed_cases']}/{v26['case_count']})",
            f"({g27['completed_cases']}/{v27['case_count']})",
        ),
        row_rate(
            "",
            "非预期人工干预率 (`unexpected_hitl_rate`)",
            g26["unexpected_hitl_rate"],
            g27["unexpected_hitl_rate"],
            f"({g26['unexpected_hitl_cases']}/{v26['case_count']})",
            f"({g27['unexpected_hitl_cases']}/{v27['case_count']})",
        ),
        "",
    ]

    # Breakdown by complexity L1 / L2 / L3
    lines.extend(
        [
            "## 3. 按复杂度分层（L1 / L2 / L3）与业务域拆解对比",
            "",
            "### 3.1 按任务复杂度分层",
            "",
            "| 复杂度层级 | 题数 | 旧版纯工具均 Token | 新版纯工具均 Token | Token 变化 | 旧版工具失败率 | 新版工具失败率 | 旧版均耗时 (s) | 新版均耗时 (s) | 旧版主轮数 | 新版主轮数 |",
            "| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    by_case_26 = {r["case_id"]: r for r in summary["runs"]["v26"]}
    by_case_27 = {r["case_id"]: r for r in summary["runs"]["v27"]}
    for comp in ("L1", "L2", "L3"):
        r26 = [r for r in summary["runs"]["v26"] if r["complexity"] == comp]
        r27 = [r for r in summary["runs"]["v27"] if r["complexity"] == comp]
        if not r26:
            continue
        a26, a27 = aggregate_version(r26), aggregate_version(r27)
        _, tok_rel = fmt_delta(a26["tokens"]["pure_tool_total_tokens"], a27["tokens"]["pure_tool_total_tokens"])
        lines.append(
            f"| **{comp}** | {len(r26)} | `{a26['tokens']['avg_pure_tool_tokens_per_case']:,.0f}` | "
            f"`{a27['tokens']['avg_pure_tool_tokens_per_case']:,.0f}` | **{tok_rel}** | "
            f"`{a26['failures']['tool_call_failure_rate']*100:.1f}%` | `{a27['failures']['tool_call_failure_rate']*100:.1f}%` | "
            f"`{a26['latency_and_rounds']['avg_e2e_duration_ms']/1000:.2f}` | `{a27['latency_and_rounds']['avg_e2e_duration_ms']/1000:.2f}` | "
            f"`{a26['latency_and_rounds']['avg_root_total_rounds']:.2f}` | `{a27['latency_and_rounds']['avg_root_total_rounds']:.2f}` |"
        )

    # Breakdown by 7 domains
    lines.extend(
        [
            "",
            "### 3.2 按 7 大业务域拆解",
            "",
            "| 业务域 | 题数 | 旧版纯工具总 Token | 新版纯工具总 Token | Token 变化 | 旧版失败/总调用 | 新版失败/总调用 | 旧版均耗时 (s) | 新版均耗时 (s) |",
            "| --- | :---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: |",
        ]
    )
    seen_domains: list[tuple[str, str]] = []
    for r in summary["runs"]["v26"]:
        pair = (r["domain"], r["domain_label"])
        if pair not in seen_domains:
            seen_domains.append(pair)
    for dom_key, dom_label in seen_domains:
        r26 = [r for r in summary["runs"]["v26"] if r["domain"] == dom_key]
        r27 = [r for r in summary["runs"]["v27"] if r["domain"] == dom_key]
        a26, a27 = aggregate_version(r26), aggregate_version(r27)
        _, tok_rel = fmt_delta(a26["tokens"]["pure_tool_total_tokens"], a27["tokens"]["pure_tool_total_tokens"])
        lines.append(
            f"| {dom_label} | {len(r26)} | `{a26['tokens']['pure_tool_total_tokens']:,}` | "
            f"`{a27['tokens']['pure_tool_total_tokens']:,}` | **{tok_rel}** | "
            f"`{a26['failures']['failed_tool_calls']}/{a26['failures']['total_tool_calls']}` | "
            f"`{a27['failures']['failed_tool_calls']}/{a27['failures']['total_tool_calls']}` | "
            f"`{a26['latency_and_rounds']['avg_e2e_duration_ms']/1000:.2f}` | "
            f"`{a27['latency_and_rounds']['avg_e2e_duration_ms']/1000:.2f}` |"
        )

    # Failure category breakdown
    lines.extend(
        [
            "",
            "### 3.3 工具失败根因分类统计",
            "",
            "| 失败类别 | 旧版失败次数 (`v26`) | 新版失败次数 (`v27`) | 说明 |",
            "| --- | ---: | ---: | --- |",
        ]
    )
    cat_labels = {
        "schema_invalid": "Schema / JSON 参数校验失败",
        "sql_rejected_or_db_error": "SQL 预检拒绝或数据库列/语法错误",
        "python_sandbox_error": "Python 沙箱运行异常或输入超限",
        "handle_or_state_error": "上下游句柄/乐观锁/状态转换错误",
        "visibility_or_exclusive": "未挂载工具越界或混批独占冲突",
        "other_tool_error": "其他工具执行错误",
    }
    for cat_key, cat_desc in cat_labels.items():
        c26 = f26["failure_categories"].get(cat_key, 0)
        c27 = f27["failure_categories"].get(cat_key, 0)
        if c26 or c27:
            lines.append(f"| `{cat_key}` | `{c26}` | `{c27}` | {cat_desc} |")
    if not f26["failure_categories"] and not f27["failure_categories"]:
        lines.append("| 无失败记录 | `0` | `0` | 全部工具调用一次成功 |")

    # Per-case full table (20 rows)
    lines.extend(
        [
            "",
            "## 4. 20 题逐题详细对照表",
            "",
            "| 题号 | 业务域 (层级) | 旧版纯工具 Token<br>(声明/回执/输出) | 新版纯工具 Token<br>(声明/回执/输出) | Token 变化 | 旧版失败/调用 | 新版失败/调用 | 旧版轮数<br>(主/全) | 新版轮数<br>(主/全) | 旧版耗时 / TTFT (s) | 新版耗时 / TTFT (s) | 完成状态<br>(旧/新) |",
            "| --- | --- | ---: | ---: | ---: | :---: | :---: | :---: | :---: | ---: | ---: | :---: |",
        ]
    )
    for cid in sorted(by_case_26.keys()):
        c26 = by_case_26[cid]
        c27 = by_case_27[cid]
        tk26, tk27 = c26["tokens"], c27["tokens"]
        _, rel = fmt_delta(tk26["pure_tool_total_tokens"], tk27["pure_tool_total_tokens"])
        ttft26 = f"{c26['ttft_ms']/1000:.1f}" if c26["ttft_ms"] is not None else "—"
        ttft27 = f"{c27['ttft_ms']/1000:.1f}" if c27["ttft_ms"] is not None else "—"
        ok26 = "PASS" if c26["completed"] else "FAIL"
        ok27 = "PASS" if c27["completed"] else "FAIL"
        lines.append(
            f"| **{cid}** | {c26['domain_label']} ({c26['complexity']}) | "
            f"`{tk26['pure_tool_total_tokens']:,}`<br><small>({tk26['tool_decl_in_tokens']:,}/{tk26['tool_hist_in_tokens']:,}/{tk26['tool_call_out_tokens']:,})</small> | "
            f"`{tk27['pure_tool_total_tokens']:,}`<br><small>({tk27['tool_decl_in_tokens']:,}/{tk27['tool_hist_in_tokens']:,}/{tk27['tool_call_out_tokens']:,})</small> | "
            f"**{rel}** | "
            f"`{c26['failed_tool_calls']}/{c26['total_tool_calls']}` | `{c27['failed_tool_calls']}/{c27['total_tool_calls']}` | "
            f"`{c26['root_total_rounds']}/{c26['all_model_rounds']}` | `{c27['root_total_rounds']}/{c27['all_model_rounds']}` | "
            f"`{c26['e2e_duration_ms']/1000:.1f}` / `{ttft26}` | `{c27['e2e_duration_ms']/1000:.1f}` / `{ttft27}` | "
            f"`{ok26}` / `{ok27}` |"
        )

    lines.extend(
        [
            "",
            "## 5. 三大维度核心发现与根因归因",
            "",
            "### 5.1 维度一：纯工具 Token 成本下降 `73.7%`（`\\$10.16` → `\\$2.67`）",
            "",
            "1. **工具声明输入开销削减 `86.0%`（`2,792,036` → `390,962` Token）**：单轮工作步平均声明体积从 `40,460 B`（`17.6` 项复合 Schema + `$defs`）降至 `9,563.5 B`（`12.4` 项扁平单一原语 Schema，单轮直降 `76.4%`），叠加主链路总轮数下降 `36.3%` 的乘数效应，彻底消除了多步推理中的声明重复计费税。",
            "2. **工具调用参数输出开销削减 `73.9%`（`156,531` → `40,877` Token）**：工程层下沉了 `connectionId`、`expectedRevision`、`candidateDigest` 等机械参数，同时 `answerProtocol=3` 将旧版在 `final_answer` JSON 参数内包裹整篇 Markdown 与证据数组的协议改为无工具纯文本流式收口。",
            "3. **工具历史回执输入开销削减 `50.7%`（`1,503,043` → `741,149` Token）**：去除了 `database_query` 的 `list_connections → list_tables → describe_table` 串行元数据多跳回执，以及 `schedule_read` 的 `list → get` 逐条拉取回执（典型案例如 `BM-19` 纯工具 Token 从 `203,171` 降至 `17,128`，降幅达 **`91.6%`**；两轮追问 `BM-20` 从 `516,580` 降至 `48,499`，降幅达 **`90.6%`**）。",
            "",
            "### 5.2 维度二：工具调用失败率下降 `67.8%`（`11.14%` → `3.59%`），自愈率提升至 `50.0%`",
            "",
            "1. **SQL 与数据库错误直降 `87.5%`（`16` 次 → `2` 次）**：单一 `sql` 原语配合最新修订的 `description` 约束与 `SAVEPOINT` 错列可见列投影，使 `L1` 层级实现 **`0.0%`（`0/34`）** 零失败。在专门考察过期列名的自愈探针题 `BM-09` 中，新版 `6` 轮、`30.4s`、`13,475` Token 一次闭环，相较旧版（`10` 轮、`103.8s`、`91,868` Token）节省 `85.3%` Token 与 `70.7%` 耗时。",
            "2. **子 Agent 委派崩溃清零（`other_tool_error` 从 `20` 次降至 `0` 次）**：旧版 `sub_agent` 因连接句柄传递与 `report_to_parent` 严格格式限制频繁返回 `subagent_delivery_failed`（如 `BM-01`、`BM-17` 单题报错 `6` 次）；新版通过连接与只读白名单确定性继承消除了交付格式报错。",
            "3. **新版剩余 `8` 次失败的客观构成与改进方向**：包含 `4` 次 `todo_write` 的状态转换冲突（`invalid_transition`，模型跳步更新待办状态，两轮内均完成自愈）、`2` 次 `python_analysis` 脚本运行异常（`BM-15` 图表路径未命中附件采集约定）、`2` 次复杂多表探索中的参数/SQL 试错。",
            "",
            "### 5.3 维度三：单题均时缩短 `56.8%`（P50 缩短 `68.5%`），有效完成率从 `40.0%` 跃升至 `75.0%`",
            "",
            "1. **消除 `answerProtocol=2` 校验死循环**：旧版单题 P50 耗时触及 `361.4s` 上限（`11/20` 题超时），核心瓶颈在于旧版 `final_answer` 的 `38` 属性契约与 `candidateDigest` / `evidenceRevision` 校验器反复打回候选答案（`BM-04`、`BM-05`、`BM-08`、`BM-10`、`BM-11`、`BM-12`、`BM-15`、`BM-20` 均在已完成 SQL 取证后卡死于收口校验重试）。新版切换为 `final_answer(mode)` 轻量门禁 + 独立流式生成后，P50 耗时降至 **`113.93s`（`-68.5%`）**，首字响应均值从 `208.96s` 缩短至 `116.63s`（`-44.2%`）。",
            "2. **新版未达标 `5` 题的透明复盘**：",
            "   - `BM-16`、`BM-18`（`L3` 深度建模/六表归因）：新版在 `347s–351s` 已进入流式正文输出并生成完整核算结论（`BM-16` 已算出 `MAE 7.31 → 5.55`，`BM-18` 已定位 `C35` 活动退款侵蚀 `9.90%`），在收尾阶段触及评测器 `360s` 硬截断阈值。",
            "   - `BM-15`（`L3` 同店/新开趋势图）：新版在 `219.5s` 正常 `completed` 并准确算出存量同店 `38.34%` 贡献占比，但 Python 脚本未按附件目录约定落盘 PNG，导致 `image/png` 产物断言未过。",
            "   - `BM-06`、`BM-17`（多子任务并发场景）：在高并发池化压测下子任务遇到上游连接瞬断转为 `paused` 状态。",
            "",
            "### 5.4 附加实证发现：无约束多步问题下的非预期 `goal`（HITL）误触发下降 `92.3%`",
            "",
            "- 在未附加“单轮直答、不创建长期目标”提示约束的首轮自然探针测试中：旧版因 `19` 个工具全量平铺暴露 `goal`，在 **`13/20`（`65.0%`）** 道普通多子句分析题（`BM-04`、`BM-05`、`BM-07`、`BM-08`、`BM-10`～`BM-18`）首轮即调用 `goal(op=\"propose\")` 挂起等待人工审批；新版通过三通道动态组装将 `goal` 移出默认常驻集后，仅 `BM-17`（含“制定排查计划”字样）`1/20`（`5.0%`）触发，**非预期 HITL 打断率下降 `92.3%`**。",
            "",
            "## 6. 工程附注（意图路由与环境隔离说明）",
            "",
            "- **意图路由修复说明**：评测准备阶段定位到 `apps/agent/src/compass_agent/routing/service.py` 第 194–196 行存在历史遗留分支 `routing_mode = \"flash_only\" if attempt_budget is not None else self.settings.compass_routing_mode`，开启受控自治预算时会绕过 JEV。本次评测在两个临时隔离 `git worktree` 中对称恢复为 `self.settings.compass_routing_mode`（`jev_with_flash`：全量 42 个会话轮次 100% 优先调用 `jev-latest`，旧版 `19/21` 轮直出、新版 `15/21` 轮直出，其余不确定轮次平滑降级 `gpt-6.1-sol`）。",
            "- **零污染现场恢复**：评测全程在独立临时工作树、独立测试数据库与独立 Redis 库（`9`/`10`）内完成；归档报告与脱敏指标后，所有临时进程、工作树、数据库及运行态缓存均已清理恢复至执行前基线状态，主工作区业务代码零变更。",
            "",
        ]
    )
    return "\n".join(lines)


async def main_async(args: argparse.Namespace) -> None:
    if args.recompute_only:
        summary = json.loads(args.summary_out.read_text(encoding="utf-8"))
        summary["aggregates"] = {
            "v26": aggregate_version(summary["runs"]["v26"]),
            "v27": aggregate_version(summary["runs"]["v27"]),
        }
        atomic_write_json(args.summary_out, summary)
        args.report_out.write_text(render_markdown_report(summary), encoding="utf-8")
        print(f"Recomputed summary and report -> {args.report_out}")
        return

    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    selected_ids = set(args.cases) if args.cases else None
    cases = [c for c in dataset["cases"] if not selected_ids or c["id"] in selected_ids]
    if not cases:
        raise ValueError("No benchmark cases matched --cases")

    def swap_db(u: str, name: str) -> str:
        sp = urlsplit(u)
        return urlunsplit((sp.scheme, sp.netloc, f"/{name}", sp.query, sp.fragment))

    service_token = os.environ["COMPASS_AGENT_SERVICE_TOKEN"]
    state_key = os.environ["COMPASS_RUNTIME_STATE_KEY"]
    base_db = os.environ["DATABASE_URL"]
    db_v26 = swap_db(base_db, "compass_agent_test_l27_bench_v26")
    db_v27 = swap_db(base_db, "compass_agent_test_l27_bench_v27")

    endpoints = {
        "v26": (args.v26_url, db_v26),
        "v27": (args.v27_url, db_v27),
    }

    checkpoint: dict[str, Any] = {"runs": {"v26": [], "v27": []}}
    if args.resume and args.raw_out.exists():
        checkpoint = json.loads(args.raw_out.read_text(encoding="utf-8"))

    done_v26 = {r["case_id"] for r in checkpoint["runs"]["v26"]}
    done_v27 = {r["case_id"] for r in checkpoint["runs"]["v27"]}
    ckpt_lock = asyncio.Lock()

    async def execute_one(ver: str, case: dict[str, Any], sem: asyncio.Semaphore) -> None:
        cid = case["id"]
        url, dbu = endpoints[ver]
        async with sem:
            print(
                f"[START] {cid} ({case['complexity']} · {case['domain_label']}) on {ver}...",
                flush=True,
            )
            result = await run_prompt_case(
                ver, url, dbu, service_token, state_key, dataset, case
            )
            if any(
                tr.get("db_status") == "failed"
                and tr.get("reason_code")
                in {"model_failed", "model_unavailable", "model_rate_limited"}
                for tr in result["turns"]
            ):
                print(
                    f"[RETRY] {cid} ({ver}) hit transient upstream {result['turns'][-1].get('reason_code')}, retrying once...",
                    flush=True,
                )
                await asyncio.sleep(3.0)
                result = await run_prompt_case(
                    ver, url, dbu, service_token, state_key, dataset, case
                )
            async with ckpt_lock:
                checkpoint["runs"][ver].append(result)
                atomic_write_json(args.raw_out, checkpoint)
            print(
                compact_json(
                    {
                        "case": cid,
                        "ver": ver,
                        "ok": result["completed"],
                        "scene": result["routed_scenes"],
                        "clf": result["classifier_sources"],
                        "e2e_s": round(result["e2e_duration_ms"] / 1000, 2),
                        "rounds": result["root_total_rounds"],
                        "calls": f"{result['failed_tool_calls']}/{result['total_tool_calls']}",
                        "pure_tool_tok": result["tokens"]["pure_tool_total_tokens"],
                    }
                ),
                flush=True,
            )

    if args.concurrency <= 1:
        single_sem = asyncio.Semaphore(1)
        for idx, case in enumerate(cases):
            cid = case["id"]
            order = ["v26", "v27"] if idx % 2 == 0 else ["v27", "v26"]
            for ver in order:
                if (ver == "v26" and cid in done_v26) or (ver == "v27" and cid in done_v27):
                    print(f"[SKIP] {cid} ({ver}) already in checkpoint", flush=True)
                    continue
                await execute_one(ver, case, single_sem)
    else:
        # Run each version pool with bounded concurrency (default 4 matching worker consumer slots)
        # Running v27 pool then v26 pool prevents cross-DB OpenSandbox slot000..015 collisions.
        for ver, done_set in (("v27", done_v27), ("v26", done_v26)):
            pending = [c for c in cases if c["id"] not in done_set]
            if not pending:
                continue
            print(
                f"[POOL] Running {len(pending)} pending cases on {ver} with concurrency={args.concurrency}...",
                flush=True,
            )
            sem = asyncio.Semaphore(args.concurrency)
            await asyncio.gather(*(execute_one(ver, c, sem) for c in pending))

    # Sort runs by case_id for deterministic output
    for ver in ("v26", "v27"):
        checkpoint["runs"][ver].sort(key=lambda r: r["case_id"])

    summary = {
        "schema_version": 1,
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset_id": dataset["dataset_id"],
        "baselines": dataset["baselines"],
        "model": {
            "provider_alias": dataset["execution_defaults"]["provider_alias"],
            "selection_mode": dataset["execution_defaults"]["selection_mode"],
            "routing_mode": "jev_with_flash",
            "official_pricing_usd_per_million": dataset["execution_defaults"][
                "official_pricing_usd_per_million"
            ],
            "tokenizer": "tiktoken/o200k_base",
        },
        "aggregates": {
            "v26": aggregate_version(checkpoint["runs"]["v26"]),
            "v27": aggregate_version(checkpoint["runs"]["v27"]),
        },
        "runs": checkpoint["runs"],
    }
    atomic_write_json(args.summary_out, summary)
    if args.write_report:
        args.report_out.write_text(render_markdown_report(summary), encoding="utf-8")
    print(f"Completed {len(cases)} cases x 2 versions -> {args.summary_out}", flush=True)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    p.add_argument("--v26-url", default="http://127.0.0.1:18102")
    p.add_argument("--v27-url", default="http://127.0.0.1:28102")
    p.add_argument("--cases", nargs="*", help="Optional subset of case IDs (e.g. BM-01 BM-19)")
    p.add_argument(
        "--raw-out", type=Path, default=Path("work/l27-bench-tmp/raw_checkpoint.json")
    )
    p.add_argument("--summary-out", type=Path, default=DEFAULT_SUMMARY)
    p.add_argument("--report-out", type=Path, default=DEFAULT_REPORT)
    p.add_argument("--resume", action="store_true")
    p.add_argument("--concurrency", type=int, default=4)
    p.add_argument("--write-report", action="store_true", default=True)
    p.add_argument("--recompute-only", action="store_true")
    return p


if __name__ == "__main__":
    asyncio.run(main_async(build_parser().parse_args()))
