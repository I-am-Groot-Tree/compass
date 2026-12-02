"""Forward-compatible skill naming and namespace grammar (Lesson 29, Feature 967)."""

from __future__ import annotations

import re

from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected

MAX_QUALIFIED_ID_LENGTH = 80
SLUG_RE = re.compile(r"^[a-z][a-z0-9_]{2,39}$")
SLASH_COMMAND_RE = re.compile(r"^/[a-z][a-z0-9-]{1,39}$")
SUBPATH_DOC_RE = re.compile(r"^(references|templates)/[a-z0-9_]+\.md$")
SUBPATH_WITH_SCRIPTS_RE = re.compile(r"^(references|templates|scripts)/[a-z0-9_]+\.(md|py)$")

RESERVED_SLUG_PREFIXES: tuple[str, ...] = (
    "builtin_",
    "compass_",
    "system_",
    "market_",
    "plugin_",
    "tenant_",
    "user_",
    "mcp_",
    "workflow_",
)

RESERVED_SLASH_COMMANDS: frozenset[str] = frozenset(
    {
        "/goal",
        "/help",
        "/clear",
        "/reset",
        "/search",
        "/plugin",
        "/plugins",
        "/market",
    }
)

FUTURE_NAMESPACES: frozenset[str] = frozenset({"market", "tenant", "user"})


def validate_builtin_slug(slug: str) -> str | None:
    """Return a localized validation error if ``slug`` violates built-in naming rules."""
    if not SLUG_RE.fullmatch(slug):
        return f"技能目录与标识 '{slug}' 须匹配 ^[a-z][a-z0-9_]{{2,39}}$。"
    if slug.startswith(RESERVED_SLUG_PREFIXES):
        return f"技能标识 '{slug}' 不得使用系统保留前缀（{', '.join(RESERVED_SLUG_PREFIXES)}）。"
    return None


def validate_slash_command(command: str) -> str | None:
    """Validate built-in level-1 slash command grammar and reserved command blacklist."""
    if not SLASH_COMMAND_RE.fullmatch(command):
        return f"slash_command '{command}' 须匹配 ^/[a-z][a-z0-9-]{{1,39}}$。"
    if command in RESERVED_SLASH_COMMANDS:
        return f"slash_command '{command}' 为系统保留命令，请更换其他名称。"
    return None


def validate_skill_subpath(rel_path: str, *, allow_scripts: bool = False) -> str | None:
    """Validate package-internal relative subpath under strict whitelist."""
    pattern = SUBPATH_WITH_SCRIPTS_RE if allow_scripts else SUBPATH_DOC_RE
    if not pattern.fullmatch(rel_path):
        allowed_desc = "references/*.md、templates/*.md" + (
            " 或 scripts/*.py" if allow_scripts else ""
        )
        return f"技能包内子路径 '{rel_path}' 不符合白名单规范（仅允许 {allowed_desc}）。"
    return None


def split_skill_id(raw_id: str) -> tuple[str, str]:
    """Split bare builtin slug or '<namespace>:<slug>' into (namespace, slug)."""
    token = raw_id.strip()
    if not token or len(token) > MAX_QUALIFIED_ID_LENGTH:
        return ("", token)
    if ":" not in token:
        return ("builtin", token)
    namespace, slug = token.split(":", 1)
    return (namespace, slug)


def normalize_skill_id(raw_id: str, *, candidates: tuple[str, ...] = ()) -> str:
    """Normalize a tool or constraint skill identifier into canonical 'builtin:<slug>'."""
    namespace, slug = split_skill_id(raw_id)
    if namespace in FUTURE_NAMESPACES:
        raise ActionableToolRejected(
            ActionableToolError(
                "skill_namespace_unsupported",
                "permission_denied",
                f"技能命名空间 '{namespace}:' 为后续插件市场预留能力，当前仅启用内置技能。",
                field="skill_id",
                candidates=candidates,
                next_action=(
                    "请从系统提示词 available_skills 中选择内置技能标识，或直接调用现有查询工具。"
                ),
            )
        )
    if namespace != "builtin" or validate_builtin_slug(slug) is not None:
        raise ActionableToolRejected(
            ActionableToolError(
                "invalid_skill_identifier",
                "fix_arguments",
                "skill_id 格式不合法或命中了保留前缀。",
                field="skill_id",
                candidates=candidates,
                next_action=(
                    "请从系统提示词 available_skills 中复制合法内置技能短名或 builtin:<slug>。"
                ),
            )
        )
    return f"builtin:{slug}"
