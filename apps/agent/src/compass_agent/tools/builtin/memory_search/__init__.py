"""Retrieve memories within the current Run's trusted scope."""

from typing import get_args

from pydantic import Field

from compass_agent.memory.client import MemoryType
from compass_agent.memory.tool import Arguments, memory_tool
from compass_agent.tools.catalog_contracts import ToolSpec


class Search(Arguments):
    query: str = Field(
        min_length=1,
        max_length=200,
        description="要翻查的历史事项、业务实体或问题关键词，至多 200 字。",
    )
    memory_type: str | None = Field(
        None,
        json_schema_extra={"enum": [*get_args(MemoryType), ""]},
        description="限定记忆类型，省略或传空字符串搜索所有类型。",
    )
    limit: int = Field(5, ge=1, le=10, description="最多返回的记忆条数（1–10），默认 5。")


async def search(client, args, _execution):
    result = await client.search(**args)
    return {
        "items": [
            {k: item[k] for k in ("id", "memory_type", "content", "valid_to")}
            for item in result["items"]
        ],
        "match_stage": result["match_stage"],
    }


SPEC: ToolSpec = memory_tool("memory_search", Search, search, writes=False)
