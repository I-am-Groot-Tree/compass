"""Meta-tool for discovering and monotonically activating deferred MCP tools."""

from __future__ import annotations

from dataclasses import replace

from pydantic import BaseModel, ConfigDict, Field

from compass_agent.prompt_assets import tool_text
from compass_agent.schemas import ToolDefinition, ToolFunction
from compass_agent.tools.builtin.tool_search.model_schema import SCHEMA
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.contracts import (
    InProcessBinding,
    RegisteredTool,
    ToolGovernance,
    ToolPolicy,
    ToolRejected,
)
from compass_agent.tools.registry import bounded_payload, parse_arguments

NAME = "tool_search"


class ToolSearchInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    query: str = Field(min_length=1, max_length=200)
    max_results: int = Field(default=5, ge=1, le=10, alias="maxResults")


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
    if "max_results" in args and "maxResults" not in args:
        args["maxResults"] = args.pop("max_results")
    return args


def registration(catalog) -> RegisteredTool:
    async def execute(args, context):
        if catalog.tool_searcher is None:
            raise ToolRejected("tool_search_unavailable")
        parsed = ToolSearchInput.model_validate(args)
        return await catalog.tool_searcher(parsed, context)

    def authorize(args, context):
        context.require_running()
        ToolSearchInput.model_validate(args)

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
        "tool_search",
        definition,
        lambda context: context.tool_searcher is not None,
        normalize_input=normalize_input,
        parallel_safe=True,
        context_factory=registration,
    ),
    governance=ToolGovernance(channel="always_on", pack="core_base", subagent_allowed=False),
)
