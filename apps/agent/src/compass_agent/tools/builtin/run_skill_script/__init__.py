"""Single entry point for declared scripts of the current Run's active skill."""

from compass_agent.prompt_assets import tool_text
from compass_agent.schemas import ToolDefinition, ToolFunction
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.contracts import (
    InProcessBinding,
    RegisteredTool,
    ToolGovernance,
    ToolPolicy,
)
from compass_agent.tools.registry import bounded_payload, parse_arguments

NAME = "run_skill_script"
SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "skill_name": {"type": "string", "description": "当前已激活的内置 Skill 短名。"},
        "script_name": {
            "type": "string",
            "description": "技能规程中声明的单段 Python 脚本文件名。",
        },
        "source_query_ids": {
            "type": "array",
            "items": {"type": "string"},
            "description": "本轮查询的 resultId 列表，校验已有构建时省略。",
        },
        "params_json": {
            "type": "string",
            "description": "JSON 对象字符串。构建时填主题与布局，校验时填构建引用与报告。",
        },
    },
    "required": ["skill_name", "script_name", "params_json"],
}


def definition(_context=None):
    return ToolDefinition(
        function=ToolFunction(name=NAME, description=tool_text(NAME), parameters=SCHEMA)
    )


def registration(catalog):
    return RegisteredTool(
        NAME,
        definition(),
        ToolPolicy(effect="local_artifact"),
        InProcessBinding(catalog.skill_script),
        parse_arguments,
        lambda _, ctx: ctx.require_running(),
        bounded_payload,
        can_deliver_asset=True,
    )


SPEC = ToolSpec(
    NAME,
    "builtin",
    "skill_script",
    definition,
    lambda ctx: ctx.skill_script is not None,
    governance=ToolGovernance(channel="always_on", pack="core_base", subagent_allowed=False),
    context_factory=registration,
)
