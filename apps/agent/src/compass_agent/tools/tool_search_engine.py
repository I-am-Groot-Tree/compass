"""Zero-dependency local BM25 + CJK bigram + exact select: engine for deferred MCP tools."""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import lru_cache

from compass_agent.tools.contracts import McpBinding, RegisteredTool

_ASCII_WORD_RE = re.compile(r"[A-Za-z][a-z]+|[A-Z]+(?=[A-Z][a-z]|\b)|[a-z0-9]+")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")


@dataclass(frozen=True, slots=True)
class ToolSearchHit:
    name: str  # Canonical registered tool name (e.g. mcp_<hex>_<hash>)
    remote_name: str  # Short remote tool name (e.g. get_promotion_schedule)
    server_name: str  # Display name of the MCP server connection
    summary: str  # Bounded single-line tool description
    score: float
    match_kind: str  # "exact_select" | "bm25"


@lru_cache(maxsize=1024)
def _tokenize_cached(text: str) -> tuple[str, ...]:
    tokens: list[str] = [m.group(0).lower() for m in _ASCII_WORD_RE.finditer(text)]
    for run in _CJK_RUN_RE.findall(text):
        if len(run) == 1:
            tokens.append(run)
            continue
        tokens.extend(run[i : i + 2] for i in range(len(run) - 1))
        if len(run) <= 6:
            tokens.append(run)
    return tuple(tokens)


def tokenize_for_tool_search(text: str) -> list[str]:
    """Split snake_case / camelCase ASCII tokens and CJK bigrams + short phrases."""
    return list(_tokenize_cached(text))


def extract_tool_display_meta(entry: RegisteredTool) -> tuple[str, str, str, str]:
    """Return (remote_name, server_name, clean_desc, param_text) without endpoints or secrets."""
    raw_desc = entry.definition.function.description if entry.definition else ""
    remote_name = entry.binding.remote_name if isinstance(entry.binding, McpBinding) else entry.name
    server_name = "内置扩展"
    clean_desc = raw_desc
    if " / " in raw_desc:
        prefix, rest = raw_desc.split(" / ", 1)
        if prefix.strip():
            server_name = prefix.strip()
        if ": " in rest:
            short_candidate, clean_desc = rest.split(": ", 1)
            if short_candidate.strip():
                remote_name = short_candidate.strip()
        else:
            clean_desc = rest
    elif isinstance(entry.binding, McpBinding):
        server_name = "MCP"
    params_schema = entry.definition.function.parameters if entry.definition else {}
    props = params_schema.get("properties", {}) if isinstance(params_schema, dict) else {}
    param_text = " ".join(
        f"{k} {v.get('description', '')}" for k, v in props.items() if isinstance(v, dict)
    )
    return remote_name, server_name, clean_desc.strip() or raw_desc.strip(), param_text


def display_label_for_entry(entry: RegisteredTool) -> str:
    """Return desensitized `<serverName>/<remoteName>` for MCP tools or native name otherwise."""
    if isinstance(entry.binding, McpBinding) or entry.name.startswith("mcp_"):
        remote, server, _, _ = extract_tool_display_meta(entry)
        return f"{server}/{remote}"
    return entry.name


def build_deferred_catalog_hint(deferred_entries: Iterable[RegisteredTool]) -> str:
    """Build deterministic frozen system-prompt suffix summarizing deferred MCP servers."""
    by_server: Counter[str] = Counter()
    sample_tools: dict[str, list[str]] = {}
    for entry in sorted(deferred_entries, key=lambda item: item.name):
        remote, server, _, _ = extract_tool_display_meta(entry)
        by_server[server] += 1
        bucket = sample_tools.setdefault(server, [])
        if len(bucket) < 3 and remote not in bucket:
            bucket.append(remote)
    if not by_server:
        return ""
    parts = []
    for server in sorted(by_server):
        samples = "、".join(sample_tools.get(server, ()))
        sample_hint = f"（含 {samples} 等）" if samples else ""
        parts.append(f"- {server}：共 {by_server[server]} 个按需工具{sample_hint}")
    return (
        "当前会话挂载了以下延迟加载扩展服务（未直接展开 Schema 以节省上下文）：\n"
        + "\n".join(parts)
        + "\n如需调用上述外部能力，请先调用 `tool_search`（支持业务关键词或 `select:工具短名`），"
        "激活后下一轮即可直接调用对应工具。"
    )


def summarize_available_servers(
    deferred_pool: Mapping[str, RegisteredTool],
) -> list[dict[str, object]]:
    """Return bounded server summary for `no_match` self-healing guidance."""
    grouped: dict[str, list[str]] = {}
    for entry in sorted(deferred_pool.values(), key=lambda item: item.name):
        remote, server, _, _ = extract_tool_display_meta(entry)
        grouped.setdefault(server, []).append(remote)
    return [
        {
            "serverName": server,
            "toolCount": len(remotes),
            "sampleTools": remotes[:6],
        }
        for server, remotes in sorted(grouped.items())
    ][:12]


def search_deferred_pool(
    deferred_pool: Mapping[str, RegisteredTool],
    query: str,
    *,
    max_results: int = 5,
) -> list[ToolSearchHit]:
    """Search authorized `deferred_pool` via `select:` exact match or field-weighted BM25."""
    cleaned = query.strip()
    if not cleaned or not deferred_pool:
        return []
    limit = max(1, min(max_results, 10))

    # 1) Exact selection mode: select:tool_a,tool_b (canonical name, remote_name, or server/remote)
    if cleaned.lower().startswith("select:"):
        raw_targets = [item.strip() for item in cleaned[7:].split(",") if item.strip()]
        hits: list[ToolSearchHit] = []
        seen: set[str] = set()
        for target in raw_targets:
            t_low = target.lower()
            for name, entry in deferred_pool.items():
                if name in seen:
                    continue
                remote, server, desc, _ = extract_tool_display_meta(entry)
                candidates = {
                    name.lower(),
                    remote.lower(),
                    f"{server}/{remote}".lower(),
                    f"mcp_{remote}".lower(),
                }
                if t_low in candidates:
                    seen.add(name)
                    hits.append(
                        ToolSearchHit(name, remote, server, desc[:180], 100.0, "exact_select")
                    )
                    break
            if len(hits) >= limit:
                break
        return hits

    # 2) Keyword / natural-language mode: field-weighted BM25 (k1=1.2, b=0.75)
    q_tokens = _tokenize_cached(cleaned)
    if not q_tokens:
        return []
    unique_q = tuple(dict.fromkeys(q_tokens))
    docs: list[tuple[str, str, str, str, Counter[str], int]] = []
    df: Counter[str] = Counter()
    for name, entry in deferred_pool.items():
        remote, server, desc, param_text = extract_tool_display_meta(entry)
        tf: Counter[str] = Counter()
        for tok in _tokenize_cached(remote):
            tf[tok] += 4  # Highest weight on remote tool identifier
        for tok in _tokenize_cached(server):
            tf[tok] += 2  # Server domain weight
        for tok in _tokenize_cached(param_text):
            tf[tok] += 2  # Parameter names & descriptions
        for tok in _tokenize_cached(desc):
            tf[tok] += 1
        doc_len = sum(tf.values()) or 1
        for tok in unique_q:
            if tf.get(tok, 0) > 0:
                df[tok] += 1
        docs.append((name, remote, server, desc, tf, doc_len))

    n_docs = len(docs)
    avgdl = sum(d[5] for d in docs) / max(1, n_docs)
    k1, b = 1.2, 0.75
    scored: list[ToolSearchHit] = []
    idf_map = {tok: math.log(1.0 + (n_docs - df[tok] + 0.5) / (df[tok] + 0.5)) for tok in unique_q}
    for name, remote, server, desc, tf, doc_len in docs:
        score = 0.0
        for tok in unique_q:
            freq = tf.get(tok, 0)
            if freq <= 0:
                continue
            score += (
                idf_map[tok] * (freq * (k1 + 1.0)) / (freq + k1 * (1.0 - b + b * doc_len / avgdl))
            )
        if score > 0.0:
            scored.append(ToolSearchHit(name, remote, server, desc[:180], round(score, 4), "bm25"))

    scored.sort(key=lambda item: (-item.score, item.name))
    return scored[:limit]
