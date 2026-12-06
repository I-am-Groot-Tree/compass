"""Forget a precise ID or a unique exact match."""

from uuid import UUID

from pydantic import Field

from compass_agent.memory.tool import Arguments, memory_tool
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected


class Forget(Arguments):
    memory_id: str | None = Field(None, description="上下文或检索回执中的精确记忆 ID，优先使用。")
    query: str | None = Field(
        None,
        min_length=1,
        max_length=200,
        description="缺少 ID 时填写正文中的精确关键词，至多 200 字。",
    )


async def forget(client, args, _execution):
    identifier = args.get("memory_id")
    if not identifier:
        query = (args.get("query") or "").strip()
        if not query:
            raise ActionableToolRejected(
                ActionableToolError(
                    "invalid_parameters",
                    "fix_arguments",
                    "需要指定待遗忘的记忆。",
                    field="memory_id",
                    next_action="传入上下文中的记忆 ID，或通过 query 提供正文关键词。",
                )
            )
        result = await client.search(query=query, limit=2, created_by_me=True)
        if result["match_stage"] != "exact" or not result["items"]:
            return {"deleted_count": 0, "deleted_ids": []}
        if len(result["items"]) != 1:
            raise ActionableToolRejected(
                ActionableToolError(
                    "ambiguous_memory",
                    "clarify_with_user",
                    "多条记忆包含这个关键词。",
                    field="query",
                    next_action="请用户明确要删除的记忆，再按精确 ID 遗忘。",
                    candidates=tuple(f"{item['id']} {item['content']}" for item in result["items"]),
                )
            )
        identifier = result["items"][0]["id"]
    try:
        memory_id = UUID(identifier)
    except ValueError:
        raise ActionableToolRejected(
            ActionableToolError(
                "invalid_parameters",
                "fix_arguments",
                "记忆 ID 格式无效。",
                field="memory_id",
                next_action="使用上下文或检索回执中的原始 ID，或仅提供 query。",
            )
        ) from None
    return await client.forget(memory_id)


SPEC: ToolSpec = memory_tool("memory_forget", Forget, forget, writes=True)
