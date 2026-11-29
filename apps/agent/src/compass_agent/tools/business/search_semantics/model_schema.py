"""Model-facing contract; execution retains the full internal domain model."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "query": {
            "type": "string",
            "description": "检索名称、别名或业务领域关键词。",
        },
        "kind": {
            "type": "string",
            "enum": ["metric", "dimension", "entity", "term"],
            "description": "限定检索的语义资产类别；省略时检索全部类别。",
        },
        "cursor": {
            "type": "string",
            "description": "翻页游标，传入上一页返回的 cursor 获取后续结果；首次检索省略。",
        },
    },
    "required": ["query"],
}
