"""Controlled SKILL.md parser and static publish-time package validator."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.orm import Session

from compass_agent.promptops.reader import PromptReader
from compass_agent.skills.bundle_sync import SKILL_PREFIX, bundle_digest, generation_dir_name
from compass_agent.skills.naming import (
    validate_builtin_slug,
    validate_skill_subpath,
    validate_slash_command,
)
from compass_agent.skills.script_manifest import PACKAGE_MEMBER, SkillScript, parse_script_manifest

L1_SUMMARY_TOKEN_LIMIT = 100
L2_BODY_TOKEN_LIMIT = 2200
L3_FILE_TOKEN_LIMIT = 2000

REF_PATH_SCAN_RE = re.compile(r"\b(?:references|templates)/[a-zA-Z0-9_.-]+\b")
DOUBLE_BRACE_RE = re.compile(r"\{\{|\}\}")
HEADING_RE = re.compile(r"^#{1,3}\s+(.+)$", re.MULTILINE)
TOOL_TOKEN_RE = re.compile(r"\b[a-z][a-z0-9_]{2,47}\b")


def estimate_tokens(text: str) -> int:
    """Conservative token upper-bound estimator aligned with Chinese/mixed UTF-8 text."""
    raw = text.strip().encode("utf-8")
    if not raw:
        return 0
    return max(1, math.ceil(len(raw) / 3))


def _unquote_yaml_scalar(raw: str) -> str:
    val = raw.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        return val[1:-1]
    return val


def parse_controlled_frontmatter(markdown_text: str) -> tuple[dict[str, Any], str]:
    """Parse strict top-of-file YAML frontmatter without unsafe object deserialization.

    Supports top-level string scalars, string lists (``- value``), and lists of
    flat string mappings (``- key: value``).
    """
    normalized = markdown_text.replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        raise ValueError("SKILL.md 缺少顶部 YAML Frontmatter 起始标记 '---'。")
    end_idx = normalized.find("\n---\n", 4)
    if end_idx < 0:
        raise ValueError("SKILL.md 缺少 YAML Frontmatter 结束标记 '---'。")

    fm_lines = normalized[4:end_idx].split("\n")
    body = normalized[end_idx + 5 :].strip()

    data: dict[str, Any] = {}
    current_key: str | None = None
    current_list: list[Any] | None = None

    for line_no, raw_line in enumerate(fm_lines, start=2):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        if indent == 0:
            if ":" not in stripped:
                raise ValueError(f"Frontmatter 第 {line_no} 行语法无效：{raw_line}")
            key, rest = stripped.split(":", 1)
            key = key.strip()
            rest = rest.strip()
            if not re.fullmatch(r"[a-z][a-z0-9_]{0,47}", key):
                raise ValueError(f"Frontmatter 第 {line_no} 行字段名非法：{key}")
            if rest == "":
                current_key = key
                current_list = []
                data[key] = current_list
            elif rest == "[]":
                current_key = None
                current_list = None
                data[key] = []
            else:
                current_key = None
                current_list = None
                data[key] = _unquote_yaml_scalar(rest)
        else:
            if current_key is None or current_list is None:
                raise ValueError(f"Frontmatter 第 {line_no} 行缩进无所属列表字段。")
            if stripped.startswith("- "):
                item_body = stripped[2:].strip()
                if ":" in item_body and not (
                    item_body.startswith('"') or item_body.startswith("'")
                ):
                    sub_k, sub_v = item_body.split(":", 1)
                    current_list.append({sub_k.strip(): _unquote_yaml_scalar(sub_v)})
                else:
                    current_list.append(_unquote_yaml_scalar(item_body))
            elif ":" in stripped and current_list and isinstance(current_list[-1], dict):
                sub_k, sub_v = stripped.split(":", 1)
                current_list[-1][sub_k.strip()] = _unquote_yaml_scalar(sub_v)
            else:
                raise ValueError(f"Frontmatter 第 {line_no} 行列表项格式无效：{raw_line}")

    return data, body


class SkillFrontmatterModel(BaseModel):
    """Agent Skills minimal frontmatter contract (name + description)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(min_length=3, max_length=64)
    description: str = Field(min_length=6, max_length=1024)


@dataclass(frozen=True, slots=True)
class SkillSubfileInfo:
    path: str
    kind: str
    title: str
    tokens: int


@dataclass(frozen=True, slots=True)
class SkillManifest:
    canonical_id: str
    slug: str
    name: str
    title: str
    slash_command: str
    description: str
    recommended_tools: tuple[str, ...]
    completion_checks: tuple[str, ...]
    body_markdown: str
    l1_tokens: int
    l2_tokens: int
    reference_files: tuple[dict[str, object], ...]
    files_by_relpath: dict[str, str]
    generation_dir: str = ""
    scripts: dict[str, SkillScript] = field(default_factory=dict)
    learned_files: tuple[str, ...] = ()


def _extract_heading_title(body: str, fallback: str) -> str:
    match = HEADING_RE.search(body)
    return match.group(1).strip() if match else fallback


def _extract_mentioned_tools(body: str, known_tools: set[str]) -> tuple[str, ...]:
    """Extract registered tool names mentioned in SKILL.md body in order of first appearance."""
    seen: list[str] = []
    for token in TOOL_TOKEN_RE.findall(body):
        if token in known_tools and token != "load_skill" and token not in seen:
            seen.append(token)
    return tuple(seen)


def _derive_completion_checks(recommended_tools: tuple[str, ...]) -> tuple[str, ...]:
    """Derive bounded completion checks from the tools referenced by a skill's SOP."""
    tool_set = set(recommended_tools)
    checks: list[str] = []
    if tool_set & {"resolve_semantics", "query_metric", "database_query"}:
        checks.append("metric_baseline_locked")
    if "python_analysis" in tool_set:
        checks.append("multidimensional_or_mix_decomposed")
    if "search_documents" in tool_set:
        checks.append("cross_source_document_checked")
    return tuple(checks)


def build_skill_manifests(
    skill_files: Mapping[str, str],
    *,
    generation_dir: str = "",
) -> tuple[dict[str, SkillManifest], list[str]]:
    """Validate a mapping of ``skills/<slug>/... -> body`` and return parsed manifests + errors."""
    from compass_agent.tools.catalog import TOOLS

    errors: list[str] = []
    if not skill_files:
        return {}, errors

    known_tools = {spec.name for spec in TOOLS} | {"load_skill"}

    grouped: dict[str, dict[str, str]] = {}
    bad_slugs: set[str] = set()
    for full_path, content in sorted(skill_files.items()):
        if not full_path.startswith(SKILL_PREFIX):
            continue
        rel_after_skills = full_path.removeprefix(SKILL_PREFIX)
        parts = rel_after_skills.split("/", 1)
        if not PACKAGE_MEMBER.fullmatch(full_path) and DOUBLE_BRACE_RE.search(content):
            errors.append(
                f"{full_path} · 技能文档与模板禁止包含未声明的 '{{{{' 或 '}}}}' 双花括号占位符。"
            )
            if len(parts) == 2:
                bad_slugs.add(parts[0])
        if len(parts) != 2:
            errors.append(f"{full_path} · 必须位于 skills/<slug>/ 包目录下。")
            continue
        slug, inner_path = parts
        grouped.setdefault(slug, {})[inner_path] = content

    seen_commands: dict[str, str] = {}
    manifests: dict[str, SkillManifest] = {}

    for slug, pkg_files in sorted(grouped.items()):
        err_before = len(errors)
        slug_err = validate_builtin_slug(slug)
        if slug_err:
            errors.append(f"skills/{slug} · {slug_err}")
            continue
        if "SKILL.md" not in pkg_files:
            errors.append(f"skills/{slug} · 缺少主干文件 SKILL.md。")
            continue

        subfiles: dict[str, str] = {}
        subfile_meta: list[dict[str, object]] = []
        for inner_path, body in sorted(pkg_files.items()):
            if inner_path == "SKILL.md":
                continue
            if PACKAGE_MEMBER.fullmatch(f"skills/{slug}/{inner_path}"):
                continue
            sub_err = validate_skill_subpath(inner_path, allow_scripts=False)
            if sub_err:
                errors.append(f"skills/{slug}/{inner_path} · {sub_err}")
                continue
            tok = estimate_tokens(body)
            if tok > L3_FILE_TOKEN_LIMIT:
                errors.append(
                    f"skills/{slug}/{inner_path} · L3 体积 {tok} Token 超限 {L3_FILE_TOKEN_LIMIT}。"
                )
            subfiles[inner_path] = body
            kind = "reference" if inner_path.startswith("references/") else "template"
            subfile_meta.append(
                {
                    "path": inner_path,
                    "kind": kind,
                    "title": _extract_heading_title(body, inner_path),
                    "tokens": tok,
                }
            )

        try:
            script_manifest = parse_script_manifest(pkg_files)
            raw_fm, md_body = parse_controlled_frontmatter(pkg_files["SKILL.md"])
            fm = SkillFrontmatterModel.model_validate(raw_fm)
        except (ValueError, ValidationError) as exc:
            errors.append(f"skills/{slug}/SKILL.md · {exc}")
            continue

        if fm.name != slug:
            errors.append(f"skills/{slug}/SKILL.md · name '{fm.name}' 须与目录 '{slug}' 一致。")
        slash_command = f"/{slug.replace('_', '-')}"
        cmd_err = validate_slash_command(slash_command)
        if cmd_err:
            errors.append(f"skills/{slug}/SKILL.md · {cmd_err}")
        elif slash_command in seen_commands:
            other = seen_commands[slash_command]
            errors.append(
                f"skills/{slug}/SKILL.md · slash_command '{slash_command}' 与 '{other}' 冲突。"
            )
        else:
            seen_commands[slash_command] = slug

        l1_tokens = estimate_tokens(fm.description)
        if l1_tokens > L1_SUMMARY_TOKEN_LIMIT:
            errors.append(
                f"skills/{slug}/SKILL.md · description {l1_tokens} Token "
                f"超限 {L1_SUMMARY_TOKEN_LIMIT}。"
            )
        l2_tokens = estimate_tokens(md_body)
        if l2_tokens > L2_BODY_TOKEN_LIMIT:
            errors.append(
                f"skills/{slug}/SKILL.md · 正文 {l2_tokens} Token 超限 {L2_BODY_TOKEN_LIMIT}。"
            )

        # Verify internal relative reference closure and prevent self-cycles
        for doc_rel, doc_text in [("SKILL.md", md_body), *subfiles.items()]:
            for mentioned in set(REF_PATH_SCAN_RE.findall(doc_text)):
                if "*" in mentioned or "..." in mentioned:
                    continue
                if mentioned == doc_rel:
                    errors.append(f"skills/{slug}/{doc_rel} · 存在循环自引用 '{mentioned}'。")
                elif mentioned not in subfiles:
                    errors.append(
                        f"skills/{slug}/{doc_rel} · 引用的包内路径 '{mentioned}' 不存在。"
                    )

        canonical_id = f"builtin:{slug}"
        if slug in bad_slugs or len(errors) > err_before:
            continue
        recommended_tools = _extract_mentioned_tools(md_body, known_tools)
        manifests[canonical_id] = SkillManifest(
            canonical_id=canonical_id,
            slug=slug,
            name=fm.name,
            title=_extract_heading_title(md_body, slug),
            slash_command=slash_command,
            description=fm.description,
            recommended_tools=recommended_tools,
            completion_checks=_derive_completion_checks(recommended_tools),
            body_markdown=md_body,
            l1_tokens=l1_tokens,
            l2_tokens=l2_tokens,
            reference_files=tuple(subfile_meta),
            scripts=script_manifest.scripts,
            learned_files=script_manifest.learned_files,
            files_by_relpath={
                **subfiles,
                **{k: v for k, v in pkg_files.items() if k.startswith("scripts/")},
            },
            generation_dir=generation_dir,
        )

    return manifests, errors


def validate_skill_package_tree(skill_files: Mapping[str, str]) -> list[str]:
    """Validate candidate skill files during PromptOps release preview or bundled scan."""
    _, errors = build_skill_manifests(skill_files)
    return errors


@lru_cache(maxsize=32)
def _cached_generation_manifests(
    generation: int,
    manifest_digest: str,
    frozen_items: tuple[tuple[str, str], ...],
) -> dict[str, SkillManifest]:
    gen_dir = generation_dir_name(generation, bundle_digest(manifest_digest, frozen_items))
    manifests, errors = build_skill_manifests(dict(frozen_items), generation_dir=gen_dir)
    if errors:
        raise ValueError("; ".join(errors[:4]))
    return manifests


def load_generation_manifests(tx: Session, generation: int) -> dict[str, SkillManifest]:
    """Load and cache parsed SkillManifests for an immutable PromptGeneration."""
    info = PromptReader.describe(tx, generation)
    published = PromptReader.published_paths(tx, generation)
    skill_paths = tuple(sorted(p for p in published if p.startswith(SKILL_PREFIX)))
    if not skill_paths:
        return {}
    loaded = PromptReader.load_exact(tx, generation, skill_paths)
    frozen_items = tuple((item.path, item.body) for item in loaded)
    return _cached_generation_manifests(generation, info.manifest_digest, frozen_items)
