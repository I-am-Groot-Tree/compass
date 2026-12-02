"""Script declarations shipped with a built-in Skill, stored as JSON-compatible YAML."""

import json
import re
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SCRIPT_NAME = re.compile(r"[a-z][a-z0-9_]{0,79}\.py")
LEARNED_NAME = re.compile(r"[a-z][a-z0-9_]{0,63}\.(?:json|md)")
PACKAGE_MEMBER = re.compile(
    r"skills/[a-z][a-z0-9_]{2,39}/(?:skill\.yaml|scripts/[a-z][a-z0-9_]{0,79}\.py"
    r"|assets/(?:templates/)?[a-z][a-z0-9_-]{0,63}\.json)"
)


class SkillScript(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    mode: Literal["build", "validate"]
    artifact_kind: str = Field(min_length=1, max_length=64)
    self_heal_file: str | None = None
    completion_message: str | None = Field(default=None, min_length=1, max_length=400)


@dataclass(frozen=True, slots=True)
class ScriptManifest:
    scripts: dict[str, SkillScript]
    learned_files: tuple[str, ...]


def parse_script_manifest(files: dict[str, str]) -> ScriptManifest:
    members = {p.removeprefix("scripts/") for p in files if p.startswith("scripts/")}
    raw = json.loads(files.get("skill.yaml", "{}"))
    if not isinstance(raw, dict) or raw.keys() - {"scripts", "learned_files"}:
        raise ValueError("skill.yaml 含未知的脚本声明")
    declarations = raw.get("scripts", {})
    if not isinstance(declarations, dict) or set(declarations) != members:
        raise ValueError("skill.yaml 与 scripts/ 中的文件名必须一致")
    if not all(SCRIPT_NAME.fullmatch(name) for name in members):
        raise ValueError("脚本必须使用单段 Python 文件名")
    learned = raw.get("learned_files", [])
    if not isinstance(learned, list) or not all(
        isinstance(key, str) and LEARNED_NAME.fullmatch(key) for key in learned
    ):
        raise ValueError("工作区规则仅支持单段 JSON 或 Markdown 文件名")
    scripts = {k: SkillScript.model_validate(v) for k, v in declarations.items()}
    if any(s.completion_message and s.mode != "validate" for s in scripts.values()):
        raise ValueError("仅校验脚本可声明资产交付完成语")
    if any(s.self_heal_file and s.self_heal_file not in learned for s in scripts.values()):
        raise ValueError("自愈规则文件必须登记在 learned_files 中")
    return ScriptManifest(
        scripts,
        tuple(dict.fromkeys(learned)),
    )
