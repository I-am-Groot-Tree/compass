"""Single progressive loader meta-tool for built-in L2 SKILL.md and L3 sub-resources."""

from __future__ import annotations

from dataclasses import replace

from pydantic import BaseModel, ConfigDict, Field

from compass_agent.prompt_assets import tool_text
from compass_agent.schemas import ToolDefinition, ToolFunction
from compass_agent.tools.builtin.load_skill.model_schema import SCHEMA
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.contracts import (
    InProcessBinding,
    RegisteredTool,
    ToolGovernance,
    ToolPolicy,
    ToolRejected,
)
from compass_agent.tools.registry import bounded_payload, parse_arguments

NAME = "load_skill"


class LoadSkillInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill_id: str = Field(min_length=2, max_length=80)
    path: str | None = Field(default=None, min_length=4, max_length=120)


def definition(_context=None) -> ToolDefinition:
    return ToolDefinition(
        function=ToolFunction(
            name=NAME,
            description=tool_text(NAME),
            parameters=SCHEMA,
        )
    )


def normalize_input(raw, _context):
    args = dict(raw)
    if "path" in args and (args["path"] is None or str(args["path"]).strip() == ""):
        args.pop("path", None)
    return args


def registration(catalog) -> RegisteredTool:
    async def execute(args, context):
        if catalog.skill_loader is None:
            raise ToolRejected("skill_loader_unavailable")
        parsed = LoadSkillInput.model_validate(args)
        return await catalog.skill_loader(parsed, context)

    def authorize(args, context):
        context.require_running()
        LoadSkillInput.model_validate(args)

    return RegisteredTool(
        NAME,
        definition(),
        ToolPolicy(effect="read_only", approval="none"),
        InProcessBinding(execute),
        parse_arguments,
        authorize,
        bounded_payload,
        parallel_safe=True,
    )


SPEC = replace(
    ToolSpec(
        NAME,
        "builtin",
        "skill_loader",
        definition,
        lambda context: context.skill_loader is not None,
        normalize_input=normalize_input,
        parallel_safe=True,
        context_factory=registration,
    ),
    governance=ToolGovernance(channel="always_on", pack="core_base", subagent_allowed=False),
)
