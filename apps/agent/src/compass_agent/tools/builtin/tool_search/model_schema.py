"""Model-facing slim schema for `tool_search` (zero $defs / title / anyOf null)."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "query": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": "搜索业务关键词，或使用 select:工具名 精确指定待激活的扩展工具。",
        },
        "maxResults": {
            "type": "integer",
            "minimum": 1,
            "maximum": 10,
            "description": "单次最多检索并激活的扩展工具数量。",
        },
    },
    "required": ["query"],
}
